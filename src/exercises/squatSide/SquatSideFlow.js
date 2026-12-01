// Side-view squat flow — mirrors SquatFlow state machine with profile-specific
// pose checks. Same voice timing, rep counting (SquatRepTracker), and feedback.

import {
  validateSideBody,
  checkSideLegStraight,
  runSideStandingCheck,
  runSideFormChecks,
  getSideSquatCoords,
} from './poseLogicSide.js';
import { SquatRepTracker } from '../squat/SquatRepTracker.js';
import { KneeAngleRepMonitor } from '../squat/kneeMonitor.js';
import { TorsoBendSideRepMonitor } from './torsoMonitorSide.js';
import { getRepSpeedWarningKey, listRepPostureWarnings, speedKeyToMessage } from '../squat/warningPriority';
import { CFG, nowSec, COLOR_GREEN, COLOR_AMBER, COLOR_RED } from '../squat/config.js';
import { VoiceManager } from '../../core/voiceManager.js';
import { primeSetIntro } from '../../core/sessionVoice.js';
import { RepeatMistakeGate } from '../common/repeatMistakeGate.js';
import {
  announceRepNow,
  buildCoachCues,
  gatedMistakeText,
  mistakesCoachingAllowed,
} from '../common/liveCoaching.js';
import { TORSO_FORWARD_BEND_MSG } from '../squat/torsoMonitor.js';
import { lockSideTempoGateAtStance } from './draw.js';

export const SIDE_PHASE = {
  WAITING_FOR_PERSON:      'waiting_for_person',
  LEGS_CHECK:              'legs_check',
  STANCE_STANDING_STRAIGHT:'stance_standing_straight',
  READY_TO_START:          'ready_to_start',
  EXERCISE_ACTIVE:         'exercise_active',
  DONE:                    'done',
};

const STANDING_GENERIC_VOICE = 'Straighten your back. Stand upright.';

const STANCE_PASS_HOLD_SEC     = 1.2;
const STANCE_ANNOUNCE_SEC      = 2.5;
const VOICE_CD_MS = 10000;

const VOICE_MSG = {
  no_person:        'Please stand in front of the camera.',
  body_not_visible: 'Please stand in front of the camera.',
  legs_begin:       'Straighten your leg and stand in profile.',
  legs_bent:        'Straighten your leg.',
  legs_ok:          'Your leg looks straight.',
  upright_begin:    'Now stand tall and straight.',
  stance_ok:        'You are standing straight. Let\'s begin the exercise.',
  do_rep_one:       'Do rep one.',
  calibrate:        'Stand tall and straight so I can calibrate your squat depth.',
  too_fast:         'Too fast.',
  too_slow:         'Too slow.',
  too_deep:         'You are squatting too deep.',
  too_early:        'You are standing up too early.',
  done:             'Congratulations. You finished every rep.',
};

function _baseResult(phase, overrides = {}) {
  return {
    phase,
    poseDetected:       false,
    landmarks:          null,
    status:             '',
    statusKind:         'info',
    drawGuideBox:       false,
    boneColor:          COLOR_GREEN,
    stanceData:         null,
    sideVis:            null,
    squatTracker:       null,
    runAnalysis:        false,
    activeFeedback:     '',
    mistake:            '',
    feedback:           '',
    repCount:           0,
    hipX: null, hipY: null, kneeX: null, kneeY: null, shoulderW: null,
    stancePassedChecks: {},
    currentStanceCheck: null,
    ...overrides,
  };
}

export class SquatSideFlow {
  constructor({ targetReps = 0, voice = true, setNumber = 1, setIntro = true, targetSeconds = 0 } = {}) {
    this._voiceEnabled = voice !== false;
    this._voice = new VoiceManager();
    this._targetReps = targetReps;
    this._sq = new SquatRepTracker();
    this._kneeMon = new KneeAngleRepMonitor();
    this._torsoMon = new TorsoBendSideRepMonitor();
    this._mistakeGate = new RepeatMistakeGate();
    this._wasInSquat = false;
    this._wasReachedFull = false;
    this._phase = SIDE_PHASE.WAITING_FOR_PERSON;
    this._repCount = 0;
    this._activeFeedback = '';
    this._mistakeText = '';
    this._announcedValidRep = 0;
    this._stancePassHoldStart = -1;
    this._legsEnteredAt = -1;
    this._readyStart = -1;
    this._stanceOkVoiceSent = false;
    this._doRepOneVoiceSent = false;
    this._doneVoiceSent = false;
    this._lastSeenRep = 0;
    CFG.squat_max_reps = targetReps;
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

  /** Soft stance escape — bent profile leg means the squat already started. */
  _isSquattingMovement(landmarks) {
    const leg = checkSideLegStraight(landmarks);
    return !!(leg?.vis && Number.isFinite(leg.angle) && leg.angle < 140);
  }

  _beginExercise(landmarks, h, { fromMovement = false } = {}) {
    const sq = this._sq;
    const coords = getSideSquatCoords(landmarks);
    this._stancePassHoldStart = -1;
    this._readyStart = nowSec();
    if (!this._stanceOkVoiceSent && !fromMovement) {
      this._stanceOkVoiceSent = true;
      this._speak(VOICE_MSG.stance_ok, { key: 'side_stance_ok', cooldownMs: 0, immediate: true });
    }
    if (!this._doRepOneVoiceSent) {
      this._doRepOneVoiceSent = true;
      if (fromMovement) {
        this._speak(VOICE_MSG.do_rep_one, { key: 'side_do_rep_one', cooldownMs: 0, immediate: true });
      } else {
        this._speakQueued(VOICE_MSG.do_rep_one, { key: 'side_do_rep_one' });
      }
    }
    if (coords) lockSideTempoGateAtStance(sq, coords.vis, h);
    this._lastSeenRep = 0;
    this._advancePhase(SIDE_PHASE.EXERCISE_ACTIVE);
  }

  _advancePhase(newPhase) {
    if (this._phase === newPhase) return;
    this._phase = newPhase;
  }

  setTargetReps(n) {
    this._targetReps = n;
    CFG.squat_max_reps = n;
  }

  toTrackerState(fr) {
    const level = fr.statusKind === 'fail' || fr.statusKind === 'warn' ? 'warn' : 'ok';
    const colors = { ok: 'rgb(34,211,166)', warn: 'rgb(245,158,11)', fail: 'rgb(239,68,68)' };
    const active = fr.phase === SIDE_PHASE.EXERCISE_ACTIVE;
    const cueText = fr.activeFeedback || fr.status || (active ? 'Tracking…' : 'Get ready…');
    const formScore = active && fr.squatTracker && !fr.squatTracker.isCalibrated
      ? Math.max(10, fr.squatTracker.calibrationPct)
      : (level === 'warn' ? 72 : 100);
    return {
      exerciseId: 'squat-side',
      repCount: fr.repCount ?? this._repCount,
      phase: active ? (fr.squatTracker?.inSquat ? 'down' : 'up') : fr.phase,
      progress: fr.squatTracker?.depthPct ?? 0,
      formScore,
      ready: [SIDE_PHASE.EXERCISE_ACTIVE, SIDE_PHASE.DONE].includes(fr.phase),
      posture: fr.statusKind === 'ok' ? 'correct' : 'warning',
      cues: buildCoachCues({
        status: cueText,
        statusKind: fr.statusKind,
        mistakeText: fr.mistake || null,
      }),
      feedback: fr.activeFeedback || null,
      skeletonColor: fr.boneColor || colors[level] || colors.ok,
      drawGuideBox: fr.drawGuideBox,
      flowPhase: fr.phase,
      stanceData: fr.stanceData,
      sideVis: fr.sideVis,
      squatTracker: fr.squatTracker,
      runAnalysis: fr.runAnalysis,
    };
  }

  tick(landmarks, w, h) {
    const now = nowSec();
    const sq = this._sq;
    const cur = this._phase;

    if (cur === SIDE_PHASE.WAITING_FOR_PERSON) {
      if (!landmarks) {
        this._speak(VOICE_MSG.no_person, { key: 'side_no_person', cooldownMs: VOICE_CD_MS });
        return _baseResult(cur, {
          poseDetected: false, landmarks: null,
          status: 'No person detected', statusKind: 'fail',
          drawGuideBox: false,
        });
      }
      const body = validateSideBody(landmarks);
      if (!body.ready) {
        this._speak(body.message || VOICE_MSG.body_not_visible, {
          key: 'side_body_' + (body.kind || 'missing'), cooldownMs: VOICE_CD_MS,
        });
        return _baseResult(cur, {
          poseDetected: true, landmarks,
          status: body.message || VOICE_MSG.body_not_visible, statusKind: 'fail',
          drawGuideBox: false, boneColor: COLOR_AMBER,
          sideVis: body.vis,
        });
      }
      // No stance gate — body visible → count immediately.
      this._beginExercise(landmarks, h, { fromMovement: false });
      // Fall through to EXERCISE_ACTIVE on the same frame.
    }

    // Legacy stance phases — skip straight to counting.
    if (
      cur === SIDE_PHASE.LEGS_CHECK
      || cur === SIDE_PHASE.STANCE_STANDING_STRAIGHT
      || cur === SIDE_PHASE.READY_TO_START
      || this._phase === SIDE_PHASE.READY_TO_START
    ) {
      if (!landmarks) {
        this._advancePhase(SIDE_PHASE.WAITING_FOR_PERSON);
        return _baseResult(SIDE_PHASE.WAITING_FOR_PERSON, {
          poseDetected: false, landmarks: null,
          status: 'No person detected', statusKind: 'fail',
          drawGuideBox: false,
        });
      }
      this._beginExercise(landmarks, h, {
        fromMovement: this._isSquattingMovement(landmarks),
      });
    }

    if (!landmarks) {
      return _baseResult(cur, {
        poseDetected: false, landmarks: null,
        status: 'Waiting for pose…', statusKind: 'info',
        drawGuideBox: false,
      });
    }

    const checks = runSideStandingCheck(landmarks);
    const coords = getSideSquatCoords(landmarks);

    if (this._phase === SIDE_PHASE.EXERCISE_ACTIVE) {
      if (!coords) {
        return _baseResult(SIDE_PHASE.EXERCISE_ACTIVE, {
          poseDetected: true, landmarks,
          status: 'Waiting for profile…', statusKind: 'info',
          squatTracker: sq, repCount: sq.count,
        });
      }

      const {
        hipX, hipY, kneeX, kneeY, footY, sw, leftGap, rightGap,
      } = coords;

      const prevCount = sq.count;
      const wasInSquat = this._wasInSquat;
      const wasReachedFull = this._wasReachedFull;
      const formChecks = runSideFormChecks(landmarks, sq._inSquat);

      sq.update(hipY, kneeY, footY, sw, leftGap, rightGap);
      sq.observeRepFormCues(formChecks.allCues);
      sq.trackTempo(hipY * h, hipX * w);

      const kneeMon = this._kneeMon;
      const torsoMon = this._torsoMon;
      if (sq._inSquat) {
        if (!wasInSquat) {
          kneeMon.onRepStart();
          torsoMon.onRepStart();
          this._mistakeGate.startRep();
          this._wasReachedFull = false;
        }
        kneeMon.updateFrame(landmarks);
        torsoMon.updateFrame(landmarks);
      } else if (wasInSquat && sq.count === prevCount) {
        kneeMon.onRepCancelled();
        torsoMon.onRepCancelled();
        this._wasReachedFull = false;
      }
      this._wasInSquat = sq._inSquat;

      if (sq._inSquat && sq.reachedFull && !wasReachedFull) {
        this._wasReachedFull = true;
        const n = sq.count + 1;
        if (n > this._announcedValidRep) {
          this._announcedValidRep = n;
          announceRepNow((text, opts) => this._speak(text, opts), n, `side_squat_rep_${n}`);
        }
      } else if (sq.reachedFull) {
        this._wasReachedFull = true;
      }

      if (sq.count > prevCount) {
        const n = sq.count;
        this._repCount = n;
        this._lastSeenRep = n;
        this._wasReachedFull = false;

        if (n > this._announcedValidRep) {
          this._announcedValidRep = n;
          announceRepNow((text, opts) => this._speak(text, opts), n, `side_squat_rep_${n}`);
        }

        const lastRep = sq.repMetrics[sq.repMetrics.length - 1];
        const speedKey = getRepSpeedWarningKey(sq);
        const kneeMsg = kneeMon.consumeEndOfRepFeedback();
        const torsoMsg = torsoMon.consumeEndOfRepFeedback();
        const warnings = listRepPostureWarnings({ speedKey, kneeMsg, torsoMsg });
        const tooEarly = !!(lastRep && !lastRep.full_depth);
        const repeated = new Set(this._mistakeGate.endRep([
          tooEarly && VOICE_MSG.too_early,
          lastRep?.too_deep && VOICE_MSG.too_deep,
          ...warnings.map((w) => w.text),
        ]));

        if (mistakesCoachingAllowed(n - 1)) {
          if (tooEarly && repeated.has(VOICE_MSG.too_early)) {
            this._speak(VOICE_MSG.too_early, { key: 'side_too_early', cooldownMs: VOICE_CD_MS });
            this._activeFeedback = VOICE_MSG.too_early;
            this._mistakeText = VOICE_MSG.too_early;
          } else {
            const warning = warnings.find((w) => repeated.has(w.text));
            if (warning) {
              this._speak(warning.text, { key: 'side_' + warning.key, cooldownMs: VOICE_CD_MS });
              this._activeFeedback = warning.text;
              this._mistakeText = warning.text;
            }
          }
        }

        const target = this._targetReps;
        if (target > 0 && n >= target) {
          if (!this._doneVoiceSent) {
            this._doneVoiceSent = true;
            this._speakQueued(VOICE_MSG.done, { key: 'side_done' });
          }
          this._advancePhase(SIDE_PHASE.DONE);
          return _baseResult(SIDE_PHASE.DONE, {
            poseDetected: true, landmarks,
            status: 'Exercise complete!', statusKind: 'ok',
            drawGuideBox: false, boneColor: COLOR_GREEN,
            squatTracker: sq, runAnalysis: false,
            activeFeedback: 'Well done!', mistake: '', feedback: 'Well done!',
            repCount: n,
            hipX, hipY, kneeX, kneeY, shoulderW: sw,
            stanceData: checks,
            sideVis: coords.vis,
            stancePassedChecks: { standing_straight: true },
          });
        }
      }

      let feedbackText = '';
      let feedbackKey = '';
      const coachOk = mistakesCoachingAllowed(sq.count);

      if (!sq.isCalibrated && !sq._inSquat) {
        feedbackText = `Stand tall to calibrate (${sq.calibrationPct}%)`;
        feedbackKey = 'calibrate';
        this._activeFeedback = feedbackText;
        this._speak(VOICE_MSG.calibrate, { key: 'side_calibrate', cooldownMs: VOICE_CD_MS });
      } else if (coachOk && sq.tooDeep && this._mistakeGate.claim(VOICE_MSG.too_deep)) {
        feedbackText = VOICE_MSG.too_deep;
        feedbackKey = 'too_deep';
      } else if (coachOk) {
        const sw2 = sq.activeSpeedWarning;
        if (sw2) {
          if (sw2.includes('fast')) {
            feedbackText = VOICE_MSG.too_fast;
            feedbackKey = 'too_fast';
          } else if (sw2.includes('slow')) {
            feedbackText = VOICE_MSG.too_slow;
            feedbackKey = 'too_slow';
          }
          if (!this._mistakeGate.claim(feedbackText)) {
            feedbackText = '';
            feedbackKey = '';
          }
        }
      }

      if (feedbackText && feedbackKey !== 'calibrate') {
        this._activeFeedback = feedbackText;
        this._mistakeText = gatedMistakeText(sq.count, feedbackText) || this._mistakeText;
        if (feedbackKey === 'too_deep') {
          this._speak(feedbackText, { key: 'side_' + feedbackKey, cooldownMs: VOICE_CD_MS });
        }
      } else if (!feedbackText && !coachOk) {
        this._mistakeText = '';
      }

      let boneColor = COLOR_GREEN;
      if (sq.tooDeep) boneColor = COLOR_RED;
      else if (sq._inSquat && formChecks.allCues.length > 0) boneColor = COLOR_AMBER;

      const mistake = gatedMistakeText(sq.count, this._mistakeText) || '';
      return _baseResult(SIDE_PHASE.EXERCISE_ACTIVE, {
        poseDetected: true, landmarks,
        status: feedbackText || (sq._inSquat ? 'Exercising' : (sq.isCalibrated ? 'Not exercising' : `Stand tall to calibrate (${sq.calibrationPct}%)`)),
        statusKind: feedbackText && feedbackKey !== 'calibrate' ? 'warn' : 'ok',
        activity: sq._inSquat ? 'exercising' : 'not_exercising',
        drawGuideBox: false, boneColor,
        stanceData: checks,
        sideVis: coords.vis,
        squatTracker: sq, runAnalysis: true,
        activeFeedback: this._activeFeedback,
        mistake,
        feedback: this._activeFeedback,
        repCount: sq.count,
        hipX, hipY, kneeX, kneeY, shoulderW: sw,
        stancePassedChecks: { standing_straight: true },
        currentStanceCheck: null,
        leanMistakeShown: coachOk && this._mistakeGate.allows(TORSO_FORWARD_BEND_MSG),
        tempoMistakeShown: coachOk && this._mistakeGate.allows(speedKeyToMessage(sq.lastTempoResult)),
      });
    }

    return _baseResult(SIDE_PHASE.DONE, {
      poseDetected: true, landmarks,
      status: 'Exercise complete!', statusKind: 'ok',
      drawGuideBox: false, boneColor: COLOR_GREEN,
      squatTracker: sq, runAnalysis: false,
      activeFeedback: 'Well done!',
      repCount: sq.count,
      stanceData: checks,
      sideVis: coords?.vis,
      stancePassedChecks: { standing_straight: true },
    });
  }

  reset() {
    this._voice.cancel();
    this._voice.resetCooldowns();
    this._sq = new SquatRepTracker();
    this._kneeMon = new KneeAngleRepMonitor();
    this._torsoMon = new TorsoBendSideRepMonitor();
    this._mistakeGate.reset();
    this._wasInSquat = false;
    this._wasReachedFull = false;
    this._mistakeText = '';
    this._announcedValidRep = 0;
    this._phase = SIDE_PHASE.WAITING_FOR_PERSON;
    this._stancePassHoldStart = -1;
    this._legsEnteredAt = -1;
    this._readyStart = -1;
    this._stanceOkVoiceSent = false;
    this._doRepOneVoiceSent = false;
    this._doneVoiceSent = false;
    this._lastSeenRep = 0;
    this._repCount = 0;
    this._activeFeedback = '';
    CFG.squat_max_reps = this._targetReps;
  }
}
