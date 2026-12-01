// Squat (front view) — delegates to SquatFlow (full fitness_posture state machine + voice).

import { exerciseDef } from '../../catalog.js';
import { LM, midpoint, shoulderWidth } from '../../core/landmarks';
import { formatTrackingResult } from '../../core/trackingSettings';
import { createScoreAverager } from '../../core/repScoring';
import { SquatFlow, PHASE } from './SquatFlow';
import { scoreSquatRep } from './repScore';
import {
  drawStanceAnkleWidthGuides,
  drawAllStanceToleranceGuides,
  drawSquatRepOverlay,
} from './draw';
import { drawFeedback } from '../common/hud.js';

function createSquatTracker(options = {}) {
  const flow = new SquatFlow(options);
  let lastRep = 0;
  let lastFr = null;
  const scores = createScoreAverager();

  return {
    reset() {
      flow.reset();
      lastRep = 0;
      lastFr = null;
      scores.reset();
    },

    setTargetReps(n) {
      flow.setTargetReps(n);
    },

    update(landmarks, frame) {
      lastFr = flow.tick(landmarks, frame.width, frame.height);
      const state = flow.toTrackerState(lastFr);

      if (state.repCount > lastRep) {
        lastRep = state.repCount;
        const metrics = lastFr.squatTracker?.repMetrics?.at(-1);
        const errors = metrics?.voice_keys || [];
        const scored = scoreSquatRep(metrics);
        scores.push(scored.score);
        state.repEvent = {
          index: lastRep,
          durationSec: metrics?.total_rep_sec ?? null,
          activeSec: metrics?.active_time_sec ?? null,
          errorKey: errors[0] || null,
          error: lastFr.activeFeedback || null,
          errors,
          good: errors.length === 0 && !lastFr.activeFeedback,
          metric: metrics?.peak_depth_pct ?? null,
          speedCue: metrics?.speed_cue ?? null,
          ...scored,
        };
      }
      if (scores.count) state.formScore = scores.value;

      state.tracking = formatTrackingResult(state);
      return state;
    },

    draw(ctx, landmarks, frame) {
      if (!landmarks || !lastFr) return;

      if (lastFr.phase === PHASE.FEET_CHECK && lastFr.stanceData?.stanceMode === 'width') {
        drawStanceAnkleWidthGuides(ctx, lastFr.stanceData, frame.width, frame.height);
      }
      else if (
        lastFr.stanceData &&
        lastFr.stanceData.stanceMode !== 'width' &&
        lastFr.stanceData.stanceMode !== 'toes' &&
        (lastFr.phase === PHASE.EXERCISE_ACTIVE || lastFr.phase === PHASE.READY_TO_START || lastFr.phase === PHASE.DONE)
      ) {
        const sustained = new Set(lastFr.stanceData.allCues || []);
        drawAllStanceToleranceGuides(
          ctx, landmarks, lastFr.stanceData, frame.width, frame.height, sustained,
        );
      }

      if (lastFr.squatTracker && lastFr.phase === PHASE.EXERCISE_ACTIVE) {
        const hip = midpoint(landmarks[LM.LEFT_HIP], landmarks[LM.RIGHT_HIP]);
        const kneeMid = midpoint(landmarks[LM.LEFT_KNEE], landmarks[LM.RIGHT_KNEE]);
        const sw = shoulderWidth(landmarks);
        drawSquatRepOverlay(
          ctx, lastFr.squatTracker, hip.x, hip.y, kneeMid.x, kneeMid.y, sw, frame.width, frame.height,
        );
      }

      // One gated mistake box + status — same HUD as lateral / leg raise.
      const mirrored = frame.mirrored !== false;
      drawFeedback(ctx, {
        mistake: lastFr.mistake || '',
        feedback: lastFr.feedback || lastFr.activeFeedback || '',
        status: lastFr.status || '',
        statusKind: lastFr.statusKind,
        banner: lastFr.banner || '',
        sustainedCues: lastFr.mistake ? [lastFr.mistake] : [],
      }, frame.width, frame.height, mirrored);
    },
  };
}

export default {
  ...exerciseDef('squat'),
  create: createSquatTracker,
};
