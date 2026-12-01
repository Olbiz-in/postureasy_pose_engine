import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PushUpFlow, PUSHUP_PHASE } from '../src/exercises/pushup/PushUpFlow.js';
import { LM } from '../src/core/landmarks.js';

function lm(x, y, visibility = 0.95) {
  return { x, y, z: 0, visibility };
}

/** High plank / start position. */
function plankPose() {
  const pts = new Array(33).fill(null).map(() => lm(0.5, 0.5, 0));
  pts[LM.LEFT_SHOULDER] = lm(0.42, 0.35);
  pts[LM.RIGHT_SHOULDER] = lm(0.58, 0.35);
  pts[LM.LEFT_ELBOW] = lm(0.40, 0.48);
  pts[LM.RIGHT_ELBOW] = lm(0.60, 0.48);
  pts[LM.LEFT_WRIST] = lm(0.40, 0.62);
  pts[LM.RIGHT_WRIST] = lm(0.60, 0.62);
  pts[LM.LEFT_HIP] = lm(0.44, 0.50);
  pts[LM.RIGHT_HIP] = lm(0.56, 0.50);
  pts[LM.LEFT_KNEE] = lm(0.44, 0.70);
  pts[LM.RIGHT_KNEE] = lm(0.56, 0.70);
  pts[LM.LEFT_ANKLE] = lm(0.44, 0.88);
  pts[LM.RIGHT_ANKLE] = lm(0.56, 0.88);
  // Folded wrists so arm angle reads near extension (~160°+) for plank.
  pts[LM.LEFT_WRIST] = lm(0.38, 0.62);
  pts[LM.RIGHT_WRIST] = lm(0.62, 0.62);
  return pts;
}

/** Lowered push-up — elbows bent. */
function downPose() {
  const pts = plankPose();
  pts[LM.LEFT_ELBOW] = lm(0.32, 0.42);
  pts[LM.RIGHT_ELBOW] = lm(0.68, 0.42);
  pts[LM.LEFT_WRIST] = lm(0.40, 0.55);
  pts[LM.RIGHT_WRIST] = lm(0.60, 0.55);
  pts[LM.LEFT_SHOULDER] = lm(0.42, 0.40);
  pts[LM.RIGHT_SHOULDER] = lm(0.58, 0.40);
  return pts;
}

describe('push-up no-stance start', () => {
  it('enters EXERCISE_ACTIVE as soon as arms are visible', () => {
    const flow = new PushUpFlow({ voice: false });
    const fr = flow.tick(plankPose());
    assert.equal(fr.phase, PUSHUP_PHASE.EXERCISE_ACTIVE);
  });

  it('stays active when the user starts lowering immediately', () => {
    const flow = new PushUpFlow({ voice: false });
    flow.tick(plankPose());
    const fr = flow.tick(downPose());
    assert.equal(fr.phase, PUSHUP_PHASE.EXERCISE_ACTIVE);
  });
});
