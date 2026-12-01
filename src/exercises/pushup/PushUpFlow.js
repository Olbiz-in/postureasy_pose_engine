// ─── PushUpFlow.js ────────────────────────────────────────────────────────────
// Push-up exercise state machine.
// Soft hand-stance setup: cue wrist placement, but if the user starts the rep
// we skip stance and count / coach immediately (no hard barrier).
//
// States:
//   WAITING_FOR_PERSON  — no upper body detected
//   SETUP_STANCE        — soft hand check (bypass on movement)
//   READY_TO_START      — @deprecated alias kept for older UI checks
//   EXERCISE_ACTIVE     — rep counting + posture feedback
//   DONE                — all target reps complete
//
// Voice is the primary feedback channel (same 10-second cooldown as squat).
// Zero imports from any squat file.

import { VoiceManager } from '../../core/voiceManager.js';
import { primeSetIntro } from '../../core/sessionVoice.js';
import { nowSec } from '../../core/landmarks.js';
import {
  PUSHUP_CFG, PUSHUP_VOICE_MSG, PUSHUP_FEEDBACK,
  PUSHUP_COLOR_GREEN, PUSHUP_COLOR_AMBER, PUSHUP_COLOR_RED,
} from './config.js';
import {
  PushUpRepTracker,
  pushupLandmarksVisible, pushupPostureLandmarksVisible,
  evaluatePushUpPosture, checkWristAlignment,
} from './PushUpRepTracker.js';
import {
  createEmptyRepAccumulator,
  accumulateRepPostureErrors,
  selectHighestPriorityPostureError,
  selectTooDeepCaptureKey,
  partitionPushUpCueKeys,
} from './repErrorPriority.js';
import { RepeatMistakeGate } from '../common/repeatMistakeGate.js';
import {
  announceRepNow,
  buildCoachCues,
  gatedMistakeText,
  mistakesCoachingAllowed,
} from '../common/liveCoaching.js';

// ── Phase constants ────────────────────────────────────────────────────────────
export const PUSHUP_PHASE = {
  WAITING_FOR_PERSON: 'pu_waiting_for_person',
  SETUP_STANCE:       'pu_setup_stance',
  /** @deprecated Kept for older UI checks; maps to SETUP_STANCE behavior. */
  READY_TO_START:     'pu_ready_to_start',
  EXERCISE_ACTIVE:    'pu_exercise_active',
  DONE:               'pu_done',
};

const VOICE_CD_MS    = 10_000;  // 10-second cooldown (same spec as squats)
const DO_REP_ONE_MSG = 'Do rep one.';
const STANCE_CUES = [
  'wrist_left_inner', 'wrist_left_outer', 'wrist_right_inner', 'wrist_right_outer',
];

function selectLiveErrorKey(postureResult) {
  if (!postureResult?.cueKeys?.length) return null;
  const { tooDeep, posture } = partitionPushUpCueKeys(postureResult.cueKeys);
  if (tooDeep.length) return selectTooDeepCaptureKey(tooDeep);
  return selectHighestPriorityPostureError(posture);
}

function firstStanceCue(cueKeys) {
  for (const key of STANCE_CUES) {
    if (cueKeys.includes(key)) return key;
  }
  return cueKeys[0] || null;
}

function _baseResult(phase, overrides = {}) {
  return {
    phase,
    poseDetected:   false,
    landmarks:      null,
    status:         '',
    statusKind:     'info',
    boneColor:      PUSHUP_COLOR_GREEN,
    activeFeedback: '',
    mistake:        '',
    feedback:       '',
    repCount:       0,
    elbowAngle:     0,
    pushupState:    'UP',
    postureResult:  null,
    sustainedCues:  null,
    runAnalysis:    false,
    pushupTracker:  null,
    stanceResult:   null,
    ...overrides,
  };
}

// ── Main hook ─────────────────────────────────────────────────────────────────

export class PushUpFlow {
  constructor({ targetReps = 0, voice = true, setNumber = 1, setIntro = true, targetSeconds = 0 } = {}) {
    this._voiceEnabled = voice !== false;
    this._voice = new VoiceManager();
    this._targetReps = targetReps;
    this._rep = new PushUpRepTracker();
    this._repAccum = createEmptyRepAccumulator();
    this._mistakeGate = new RepeatMistakeGate();
    this._phase = PUSHUP_PHASE.WAITING_FOR_PERSON;
    this._repCount = 0;
    this._activeFeedback = '';
    this._mistakeText = '';
    this._announcedValidRep = 0;
    this._setupBeginSent = false;
    this._startVoiceSent = false;
    this._doneVoiceSent = false;
    this._stancePassSince = -1;
    this._lastLiveCueKey = '';
    PUSHUP_CFG.pushup_max_reps = targetReps;
    primeSetIntro(this._voice, {
      enabled: this._voiceEnabled, setIntro, setNumber, targetReps: this._targetReps, targetSeconds,
    });
  }

  _speak(text, opts) {
    if (!this._voiceEnabled) return false;
    return this._voice.speak(text, opts);
  }

  _speakQueued(text, opts) {
    if (!this._voiceEnabled) return false;
    return this._voice.speakQueued(text, opts);
  }

  _advancePhase(newPhase) {
    if (this._phase === newPhase) return;
    this._phase = newPhase;
  }

  _enterExercise({ stanceOk = false } = {}) {
    if (!this._startVoiceSent) {
      this._startVoiceSent = true;
      if (stanceOk) {
        this._speakQueued(PUSHUP_VOICE_MSG.stance_ok, { key: 'pu_stance_ok' });
      } else {
        this._speak(PUSHUP_VOICE_MSG.start_exercise, {
          key: 'pu_start_exercise', cooldownMs: 0, immediate: true,
        });
      }
      this._speakQueued(DO_REP_ONE_MSG, { key: 'pu_do_rep_one' });
    }
    this._stancePassSince = -1;
    this._advancePhase(PUSHUP_PHASE.EXERCISE_ACTIVE);
  }

  /** True when the user has started lowering into a push-up (soft stance escape). */
  _movementStarted(elbowAngle) {
    const startAt = PUSHUP_CFG.stance_movement_start_angle ?? 140;
    return Number.isFinite(elbowAngle) && elbowAngle < startAt;
  }

  setTargetReps(n) {
    this._targetReps = n;
    PUSHUP_CFG.pushup_max_reps = n;
  }

  toTrackerState(fr) {
    const level = fr.statusKind === 'fail' || fr.statusKind === 'warn' ? 'warn' : 'ok';
    const colors = { ok: 'rgb(34,211,166)', warn: 'rgb(245,158,11)', fail: 'rgb(239,68,68)' };
    const setup = fr.phase === PUSHUP_PHASE.SETUP_STANCE || fr.phase === PUSHUP_PHASE.READY_TO_START;
    return {
      exerciseId: 'pushup',
      repCount: fr.repCount ?? this._repCount,
      phase: fr.pushupState === 'DOWN' ? 'down' : fr.pushupState === 'UP' ? 'up' : fr.phase,
      progress: fr.elbowAngle ? Math.max(0, Math.min(1, (180 - fr.elbowAngle) / 100)) : 0,
      formScore: 100,
      ready: [PUSHUP_PHASE.EXERCISE_ACTIVE, PUSHUP_PHASE.DONE].includes(fr.phase),
      posture: fr.postureResult?.primaryColorKey === 'red' ? 'incorrect' : 'correct',
      cues: buildCoachCues({
        status: fr.activeFeedback || fr.status || 'Tracking…',
        statusKind: fr.statusKind,
        mistakeText: fr.mistake || null,
      }),
      feedback: fr.activeFeedback || null,
      skeletonColor: fr.boneColor || colors[level] || colors.ok,
      elbowAngle: fr.elbowAngle,
      flowPhase: fr.phase,
      pushupTracker: fr.pushupTracker,
      postureResult: fr.postureResult,
      stanceResult: fr.stanceResult,
      setupPhase: setup,
    };
  }

  tick(landmarks) {
    const rep = this._rep;
    const cur = this._phase;
    const now = nowSec();

    // ══ WAITING_FOR_PERSON / SETUP — no stance gate; count immediately ═══════
    if (
      cur === PUSHUP_PHASE.WAITING_FOR_PERSON
      || this._phase === PUSHUP_PHASE.SETUP_STANCE
      || this._phase === PUSHUP_PHASE.READY_TO_START
    ) {
      if (!landmarks || !pushupLandmarksVisible(landmarks)) {
        this._speak(PUSHUP_VOICE_MSG.no_person, { key: 'pu_no_person', cooldownMs: VOICE_CD_MS });
        return _baseResult(PUSHUP_PHASE.WAITING_FOR_PERSON, {
          status: 'No person detected', statusKind: 'fail',
          pushupTracker: rep,
        });
      }
      this._stancePassSince = -1;
      this._enterExercise({ stanceOk: false });
      // Fall through to EXERCISE_ACTIVE on the same frame.
    }

    // ══ EXERCISE_ACTIVE — rep flow matches squat: live cues during rep, next-rep prompt on complete ══
    if (this._phase === PUSHUP_PHASE.EXERCISE_ACTIVE) {
      if (!landmarks) {
        return _baseResult(PUSHUP_PHASE.EXERCISE_ACTIVE, {
          status: 'Hold position…', statusKind: 'info',
          repCount: rep.count, pushupState: rep.state,
          elbowAngle: rep.smoothAngle, runAnalysis: false,
          pushupTracker: rep,
        });
      }

      let elbowAngle = rep.smoothAngle;
      let postureResult = null;
      let feedbackText = '';
      let repCompleteErrors = null;

      if (pushupLandmarksVisible(landmarks)) {
        elbowAngle = rep.updateAngle(landmarks);
        const stateBefore = rep.state;
        const prevCount   = rep.count;

        rep.detectAndCount(elbowAngle);

        if (stateBefore !== 'DOWN' && rep.state === 'DOWN') {
          this._repAccum = createEmptyRepAccumulator();
          this._lastLiveCueKey = '';
          this._mistakeGate.startRep();
          // Valid bottom reached → announce "Rep N" while they push up.
          const n = rep.count + 1;
          if (n > this._announcedValidRep) {
            this._announcedValidRep = n;
            announceRepNow((text, opts) => this._speak(text, opts), n, `pu_rep_${n}`);
          }
        }

        if (pushupPostureLandmarksVisible(landmarks)) {
          const evalState = stateBefore === 'DOWN' ? 'DOWN' : rep.state;
          postureResult = evaluatePushUpPosture(landmarks, elbowAngle, evalState);
          if (stateBefore === 'DOWN' || rep.state === 'DOWN') {
            accumulateRepPostureErrors(this._repAccum, postureResult);
          }
        }

        // ── Rep completed ───────────────────────────────────────────────────
        if (stateBefore === 'DOWN' && rep.state === 'UP' && rep.count > prevCount) {
          const n = rep.count;
          this._repCount = n;
          repCompleteErrors = [...this._repAccum.cues, ...this._repAccum.tooDeepKeys];
          const repeated = this._mistakeGate.endRep(repCompleteErrors);

          if (n > this._announcedValidRep) {
            this._announcedValidRep = n;
            announceRepNow((text, opts) => this._speak(text, opts), n, `pu_rep_${n}`);
          }

          if (mistakesCoachingAllowed(n - 1) && repeated[0]) {
            const msg = PUSHUP_VOICE_MSG[repeated[0]] || PUSHUP_FEEDBACK[repeated[0]];
            if (msg) {
              this._speak(msg, { key: `pu_rep_${n}_${repeated[0]}`, cooldownMs: VOICE_CD_MS });
              this._activeFeedback = msg;
              this._mistakeText = msg;
            }
          }

          const target = this._targetReps;
          if (target > 0 && n >= target) {
            if (!this._doneVoiceSent) {
              this._doneVoiceSent = true;
              this._speakQueued(PUSHUP_VOICE_MSG.done, { key: 'pu_done' });
            }
            this._advancePhase(PUSHUP_PHASE.DONE);
            this._repAccum = createEmptyRepAccumulator();
            this._lastLiveCueKey = '';
            return _baseResult(PUSHUP_PHASE.DONE, {
              poseDetected: true, landmarks,
              status: 'Exercise complete!', statusKind: 'ok',
              repCount: n, elbowAngle, pushupState: rep.state,
              activeFeedback: 'Well done!', mistake: '', feedback: 'Well done!',
              runAnalysis: false,
              pushupTracker: rep, postureResult, repCompleteErrors,
            });
          }

          this._repAccum = createEmptyRepAccumulator();
          this._lastLiveCueKey = '';
          if (!this._mistakeText) this._activeFeedback = '';
        }
      } else if (pushupPostureLandmarksVisible(landmarks)) {
        postureResult = evaluatePushUpPosture(landmarks, elbowAngle, rep.state);
      }

      // Live feedback during the rep — only after first completed rep.
      if (mistakesCoachingAllowed(rep.count) && rep.state === 'DOWN' && postureResult) {
        const liveKey = selectLiveErrorKey({ cueKeys: this._mistakeGate.filter(postureResult.cueKeys) });
        if (liveKey) {
          const liveMsg = PUSHUP_VOICE_MSG[liveKey];
          if (liveMsg) {
            feedbackText = liveMsg;
            this._activeFeedback = liveMsg;
            this._mistakeText = liveMsg;
            this._speak(liveMsg, { key: `pu_live_${liveKey}`, cooldownMs: VOICE_CD_MS });
            this._lastLiveCueKey = liveKey;
          }
        } else {
          this._lastLiveCueKey = '';
        }
      }

      let boneColor = PUSHUP_COLOR_GREEN;
      if (postureResult) {
        if (postureResult.skeletonColorKey === 'red') boneColor = PUSHUP_COLOR_RED;
        else if (postureResult.skeletonColorKey === 'yellow') boneColor = PUSHUP_COLOR_AMBER;
      }

      const mistake = gatedMistakeText(rep.count, this._mistakeText) || '';
      return _baseResult(PUSHUP_PHASE.EXERCISE_ACTIVE, {
        poseDetected: true, landmarks, boneColor,
        status: feedbackText || this._activeFeedback || (rep.state === 'DOWN' ? 'Lowering…' : 'Pushing up…'),
        statusKind: postureResult?.primaryColorKey === 'red' ? 'warn' : 'ok',
        repCount: rep.count, elbowAngle, pushupState: rep.state,
        postureResult,
        activeFeedback: feedbackText || this._activeFeedback,
        mistake,
        feedback: feedbackText || this._activeFeedback,
        runAnalysis: true,
        pushupTracker: rep,
        repCompleteErrors,
      });
    }

    // ══ DONE ══════════════════════════════════════════════════════════════════
    return _baseResult(PUSHUP_PHASE.DONE, {
      poseDetected: !!landmarks, landmarks,
      status: 'Exercise complete!', statusKind: 'ok',
      repCount: rep.count, activeFeedback: 'Well done!',
      pushupTracker: rep,
    });
  }

  // ── Reset ──────────────────────────────────────────────────────────────────
  reset() {
    this._voice.cancel();
    this._voice.resetCooldowns();
    this._rep  = new PushUpRepTracker();
    this._repAccum = createEmptyRepAccumulator();
    this._mistakeGate.reset();
    this._phase          = PUSHUP_PHASE.WAITING_FOR_PERSON;
    this._setupBeginSent = false;
    this._startVoiceSent = false;
    this._doneVoiceSent  = false;
    this._stancePassSince = -1;
    this._repCount = 0;
    this._activeFeedback = '';
    this._mistakeText = '';
    this._announcedValidRep = 0;
    this._lastLiveCueKey = '';
    PUSHUP_CFG.pushup_max_reps = this._targetReps;
    console.log('[PushUpFlow] Reset to WAITING_FOR_PERSON');
  }
}
