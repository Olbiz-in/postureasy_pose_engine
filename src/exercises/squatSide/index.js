// Side-view squat — delegates to SquatSideFlow (same state machine as front view).

import { exerciseDef } from '../../catalog.js';
import { formatTrackingResult } from '../../core/trackingSettings';
import { createScoreAverager } from '../../core/repScoring';
import { SquatSideFlow, SIDE_PHASE } from './SquatSideFlow.js';
import { scoreSquatRep } from '../squat/repScore';
import { drawSideSquatTorsoTolerance } from './draw.js';
import {
  drawSquatRepOverlay,
  drawTempoGateOverlay,
} from '../squat/draw';
import { drawFeedback } from '../common/hud.js';

function createSideSquatTracker(options = {}) {
  const flow = new SquatSideFlow(options);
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

      const vis = lastFr.sideVis || lastFr.stanceData?.vis;
      if (vis && lastFr.stanceData) {
        const inSquat = lastFr.phase === SIDE_PHASE.EXERCISE_ACTIVE
          && lastFr.squatTracker?.inSquat;
        drawSideSquatTorsoTolerance(ctx, vis, frame.width, frame.height, inSquat && !!lastFr.leanMistakeShown);
      }

      if (lastFr.squatTracker && lastFr.phase === SIDE_PHASE.EXERCISE_ACTIVE && vis) {
        drawSquatRepOverlay(
          ctx,
          lastFr.squatTracker,
          vis.hip.x,
          vis.hip.y,
          vis.knee.x,
          vis.knee.y,
          lastFr.shoulderW || vis.legLen,
          frame.width,
          frame.height,
        );
        drawTempoGateOverlay(ctx, lastFr.squatTracker, frame.width, frame.height, !!lastFr.tempoMistakeShown);
      }

      const mirrored = frame.mirrored === true;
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
  ...exerciseDef('squat-side'),
  create: createSideSquatTracker,
};
