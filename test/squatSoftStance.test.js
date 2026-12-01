import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SquatFlow, PHASE } from '../src/exercises/squat/SquatFlow.js';
import { LM } from '../src/exercises/squat/config.js';

function lm(x, y, visibility = 0.95) {
  return { x, y, z: 0, visibility };
}

/** Standing front pose with shoulder-width feet. */
function standingPose() {
  const pts = new Array(33).fill(null).map(() => lm(0.5, 0.5, 0));
  pts[LM.LEFT_SHOULDER] = lm(0.40, 0.25);
  pts[LM.RIGHT_SHOULDER] = lm(0.60, 0.25);
  pts[LM.LEFT_HIP] = lm(0.42, 0.48);
  pts[LM.RIGHT_HIP] = lm(0.58, 0.48);
  pts[LM.LEFT_KNEE] = lm(0.42, 0.70);
  pts[LM.RIGHT_KNEE] = lm(0.58, 0.70);
  pts[LM.LEFT_ANKLE] = lm(0.40, 0.92);
  pts[LM.RIGHT_ANKLE] = lm(0.60, 0.92);
  pts[LM.LEFT_HEEL] = lm(0.40, 0.94);
  pts[LM.RIGHT_HEEL] = lm(0.60, 0.94);
  pts[LM.LEFT_FOOT_INDEX] = lm(0.40, 0.96);
  pts[LM.RIGHT_FOOT_INDEX] = lm(0.60, 0.96);
  pts[LM.NOSE] = lm(0.50, 0.12);
  return pts;
}

/** Deep crouch — hip much closer to ankles / torso compressed. */
function crouchPose() {
  const pts = standingPose();
  pts[LM.LEFT_HIP] = lm(0.42, 0.72);
  pts[LM.RIGHT_HIP] = lm(0.58, 0.72);
  pts[LM.LEFT_KNEE] = lm(0.40, 0.82);
  pts[LM.RIGHT_KNEE] = lm(0.60, 0.82);
  pts[LM.LEFT_SHOULDER] = lm(0.40, 0.55);
  pts[LM.RIGHT_SHOULDER] = lm(0.60, 0.55);
  return pts;
}

describe('squat no-stance start', () => {
  it('enters EXERCISE_ACTIVE as soon as the body is visible', () => {
    const flow = new SquatFlow({ voice: false });
    const fr = flow.tick(standingPose(), 640, 480);
    assert.equal(fr.phase, PHASE.EXERCISE_ACTIVE);
    assert.equal(fr.runAnalysis, true);
  });

  it('stays active when the user starts squatting immediately', () => {
    const flow = new SquatFlow({ voice: false });
    flow.tick(standingPose(), 640, 480);
    const fr = flow.tick(crouchPose(), 640, 480);
    assert.equal(fr.phase, PHASE.EXERCISE_ACTIVE);
    assert.equal(fr.runAnalysis, true);
  });
});
