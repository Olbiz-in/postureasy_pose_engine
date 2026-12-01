// Side-view push-up exercise definition. Tracks back straightness, depth, full
// extension and hand placement, counting reps from the visible-side elbow angle.

import { exerciseDef } from '../../catalog.js';
import { nowSec } from '../../core/landmarks';
import { VoiceManager } from '../../core/voiceManager.js';
import { primeSetIntro } from '../../core/sessionVoice.js';
import { createScoreAverager } from '../../core/repScoring';
import { RepeatMistakeGate } from '../common/repeatMistakeGate.js';
import {
  announceRepNow,
  buildCoachCues,
  gatedMistakeText,
  mistakesCoachingAllowed,
} from '../common/liveCoaching.js';
import { drawFeedback } from '../common/hud.js';
import { SIDE_PUSHUP_CFG, SIDE_PUSHUP_FEEDBACK, FORM_COLORS } from './config';
import { scoreSidePushUpRep } from './repScore';
import { drawSidePushUpGuides } from './draw';
import {
  SidePushUpRepTracker,
  sidePushupArmLandmarksVisible,
  sidePushupLandmarksVisible,
  sidePushupPostureLandmarksVisible,
  evaluateSidePushUpPosture,
} from './SidePushUpRepTracker';

const VOICE_CD_MS = 10_000;
const DO_REP_ONE_MSG = 'Do rep one.';

const VOICE_MSG = {
  no_person: 'No person detected.',
  setup_begin: 'Turn sideways so your full profile is visible.',
  stance_ok: 'Side profile looks good. Start the exercise.',
  start_exercise: 'Start the exercise.',
  done: 'Congratulations. You finished every rep.',
};

// Single-error-per-rep priority (highest first).
const SIDE_PUSHUP_PRIORITY = [
  { label: 'Back not straight', keys: ['back_sagging', 'back_piking'] },
  { label: 'Too deep', keys: ['pushup_too_deep', 'pushup_shoulder_deep'] },
  { label: 'Partial rep', keys: ['pushup_partial_extension'] },
  { label: 'Not deep enough', keys: ['pushup_not_deep_enough'] },
  { label: 'Hand placement', keys: ['hand_too_forward', 'hand_too_low'] },
];

function selectPrimaryError(keys) {
  const set = new Set(keys);
  for (const group of SIDE_PUSHUP_PRIORITY) {
    for (const key of group.keys) {
      if (set.has(key)) return { key, label: group.label };
    }
  }
  return null;
}

function createSidePushUpTracker(options = {}) {
  const voiceEnabled = options.voice !== false;
  const voice = new VoiceManager();
  primeSetIntro(voice, {
    enabled: voiceEnabled,
    setIntro: options.setIntro !== false,
    setNumber: options.setNumber,
    targetReps: options.targetReps,
    targetSeconds: options.targetSeconds,
  });
  const rep = new SidePushUpRepTracker();
  let repErrorKeys = new Set();
  const mistakeGate = new RepeatMistakeGate({ pick: (k) => selectPrimaryError(k)?.key ?? null });
  const scores = createScoreAverager();
  let downStartT = -1;
  let cycleStartT = -1;
  let cycleMinAngle = 180;
  let hipDevSum = 0;
  let hipDevN = 0;
  let setupBeginSent = false;
  let readyVoiceSent = false;
  let doneVoiceSent = false;
  let lastLiveCueKey = '';
  let stancePassSince = -1;
  /** Soft setup finished (pass or movement bypass). Never re-blocks counting. */
  let exerciseStarted = false;
  let announcedValidRep = 0;
  let mistakeText = '';

  if (Number(options.targetReps) > 0) {
    SIDE_PUSHUP_CFG.pushup_max_reps = Number(options.targetReps);
  }

  const speak = (text, opts) => {
    if (!voiceEnabled) return false;
    return voice.speak(text, opts);
  };
  const speakQueued = (text, opts) => {
    if (!voiceEnabled) return false;
    return voice.speakQueued(text, opts);
  };

  function progressFor(angle) {
    const lo = SIDE_PUSHUP_CFG.depth_target_min;
    return Math.max(0, Math.min(1, (180 - angle) / (180 - lo)));
  }

  function enterExercise({ stanceOk = false } = {}) {
    exerciseStarted = true;
    stancePassSince = -1;
    if (!readyVoiceSent) {
      readyVoiceSent = true;
      if (stanceOk) {
        speakQueued(VOICE_MSG.stance_ok, { key: 'side_pu_stance_ok' });
      } else {
        speak(VOICE_MSG.start_exercise, { key: 'side_pu_start', cooldownMs: 0, immediate: true });
      }
      speakQueued(DO_REP_ONE_MSG, { key: 'side_pu_do_rep_one' });
    }
  }

  function movementStarted(elbowAngle) {
    const startAt = SIDE_PUSHUP_CFG.stance_movement_start_angle ?? 145;
    return Number.isFinite(elbowAngle) && elbowAngle < startAt;
  }

  return {
    reset() {
      rep.reset();
      repErrorKeys = new Set();
      mistakeGate.reset();
      scores.reset();
      downStartT = -1;
      cycleStartT = -1;
      cycleMinAngle = 180;
      hipDevSum = 0;
      hipDevN = 0;
      setupBeginSent = false;
      readyVoiceSent = false;
      doneVoiceSent = false;
      lastLiveCueKey = '';
      stancePassSince = -1;
      exerciseStarted = false;
      announcedValidRep = 0;
      mistakeText = '';
      voice.cancel();
      voice.resetCooldowns();
    },

    setTargetReps(n) {
      SIDE_PUSHUP_CFG.pushup_max_reps = Number(n) > 0 ? Number(n) : 0;
    },

    update(landmarks) {
      // Arms are enough to track — full side profile is a soft stance check only.
      if (!landmarks || !sidePushupArmLandmarksVisible(landmarks)) {
        speak(VOICE_MSG.no_person, { key: 'side_pu_no_person', cooldownMs: VOICE_CD_MS });
        return {
          repCount: rep.count,
          phase: exerciseStarted ? (rep.state === 'DOWN' ? 'down' : 'up') : 'idle',
          progress: 0,
          formScore: scores.value,
          ready: exerciseStarted,
          cues: [{ level: 'info', text: 'Get into push-up position' }],
          feedback: null,
          repEvent: null,
          skeletonColor: FORM_COLORS.green,
          elbowAngle: 0,
          pushupState: rep.state,
          visibleSide: rep.visibleSide,
        };
      }

      const elbowAngle = rep.updateAngle(landmarks);

      // No stance gate — arms visible → count immediately.
      if (!exerciseStarted) {
        enterExercise({ stanceOk: false });
      }

      const visibleSide = rep.visibleSide;
      const stateBefore = rep.state;
      const completed = rep.detectAndCount(elbowAngle);

      if (stateBefore !== 'DOWN' && rep.state === 'DOWN') {
        repErrorKeys = new Set();
        downStartT = nowSec();
        mistakeGate.startRep();
        const n = rep.count + 1;
        if (n > announcedValidRep) {
          announcedValidRep = n;
          announceRepNow(speak, n, `side_pu_rep_${n}`);
        }
      }
      if (cycleStartT < 0 && elbowAngle < SIDE_PUSHUP_CFG.up_threshold) cycleStartT = nowSec();
      if (cycleStartT >= 0) cycleMinAngle = Math.min(cycleMinAngle, elbowAngle);

      let posture = null;
      const coachOk = mistakesCoachingAllowed(rep.count);
      if (sidePushupPostureLandmarksVisible(landmarks, visibleSide)) {
        const evalState = stateBefore === 'DOWN' ? 'DOWN' : rep.state;
        posture = evaluateSidePushUpPosture(landmarks, elbowAngle, evalState, visibleSide);
        for (const key of posture.cueKeys) repErrorKeys.add(key);
        if (cycleStartT >= 0 && Number.isFinite(posture.hipDevRatio)) {
          hipDevSum += posture.hipDevRatio;
          hipDevN += 1;
        }

        // Live voice during the rep — only after first completed rep.
        const primaryKey = coachOk && mistakeGate.claim(posture.cueKeys[0]) ? posture.cueKeys[0] : '';
        if (primaryKey && primaryKey !== lastLiveCueKey) {
          const msg = SIDE_PUSHUP_FEEDBACK[primaryKey];
          if (msg) {
            mistakeText = msg;
            speak(msg, { key: `side_pu_live_${primaryKey}`, cooldownMs: VOICE_CD_MS });
          }
        }
        lastLiveCueKey = primaryKey;
      } else {
        lastLiveCueKey = '';
      }

      let repEvent = null;
      let feedback = null;
      if (completed) {
        const n = rep.count;
        const startT = cycleStartT >= 0 ? cycleStartT : downStartT;
        const durationSec = startT > 0 ? +(nowSec() - startT).toFixed(2) : null;
        const primary = selectPrimaryError(repErrorKeys);
        const good = primary == null;
        const shown = selectPrimaryError(mistakeGate.endRep([...repErrorKeys]));
        if (n > announcedValidRep) {
          announcedValidRep = n;
          announceRepNow(speak, n, `side_pu_rep_${n}`);
        }
        if (mistakesCoachingAllowed(n - 1) && shown) {
          feedback = SIDE_PUSHUP_FEEDBACK[shown.key] || shown.label;
          mistakeText = feedback;
        } else if (good) {
          feedback = `Rep ${n} — nice work!`;
        }
        const scored = scoreSidePushUpRep({
          errors: [...repErrorKeys],
          durationSec,
          minAngle: cycleMinAngle,
          hipDevMean: hipDevN ? hipDevSum / hipDevN : 0,
        });
        scores.push(scored.score);

        if (mistakesCoachingAllowed(n - 1) && shown) {
          speakQueued(SIDE_PUSHUP_FEEDBACK[shown.key] || shown.label, {
            key: `side_pu_rep_${n}_${shown.key}`,
          });
        }

        const target = SIDE_PUSHUP_CFG.pushup_max_reps;
        if (target > 0 && n >= target && !doneVoiceSent) {
          doneVoiceSent = true;
          speakQueued(VOICE_MSG.done, { key: 'side_pu_done' });
        }

        repEvent = {
          index: n,
          durationSec,
          errorKey: primary ? primary.key : null,
          error: primary ? primary.label : null,
          errors: [...repErrorKeys],
          good,
          metric: +elbowAngle.toFixed(1),
          ...scored,
        };
        repErrorKeys = new Set();
        downStartT = -1;
        cycleStartT = -1;
        cycleMinAngle = 180;
        hipDevSum = 0;
        hipDevN = 0;
      }

      let status = 'Push to full extension';
      let statusKind = 'ok';
      if (rep.state === 'DOWN') status = 'Lower with control — keep your back straight';
      if (coachOk && posture?.primaryColorKey === 'red' && posture.primaryMessage) {
        status = posture.primaryMessage;
        statusKind = 'warn';
        mistakeText = posture.primaryMessage;
      } else if (coachOk && posture?.primaryColorKey === 'yellow' && posture.primaryMessage) {
        status = posture.primaryMessage;
        statusKind = 'warn';
      }
      const mistake = gatedMistakeText(rep.count, mistakeText) || '';
      const cues = buildCoachCues({ status, statusKind, mistakeText: mistake || null });

      const skeletonColor = posture ? FORM_COLORS[posture.skeletonColorKey] || FORM_COLORS.green : FORM_COLORS.green;

      return {
        repCount: rep.count,
        phase: rep.state === 'DOWN' ? 'down' : 'up',
        progress: progressFor(elbowAngle),
        formScore: scores.value,
        ready: true,
        cues,
        feedback: feedback || status,
        mistake,
        status,
        statusKind,
        repEvent,
        skeletonColor,
        elbowAngle: +elbowAngle.toFixed(1),
        pushupState: rep.state,
        visibleSide,
      };
    },

    draw(ctx, landmarks, frame, state) {
      drawSidePushUpGuides(ctx, landmarks, frame, {
        state: state?.pushupState || rep.state,
        elbowAngle: state?.elbowAngle ?? rep.smoothAngle,
        visibleSide: state?.visibleSide || rep.visibleSide,
      });
      const mirrored = frame.mirrored === true;
      drawFeedback(ctx, {
        mistake: state?.mistake || '',
        feedback: state?.feedback || '',
        status: state?.status || '',
        statusKind: state?.statusKind,
        sustainedCues: state?.mistake ? [state.mistake] : [],
      }, frame.width, frame.height, mirrored);
    },
  };
}

export default {
  ...exerciseDef('pushup-side'),
  create: createSidePushUpTracker,
};
