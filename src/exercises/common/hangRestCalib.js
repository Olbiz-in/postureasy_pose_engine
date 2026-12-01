// Shared hang-rest learning for live arm exercises that skip stance calibration.
//
// Defaults like rest_wrist=1.7 assume a full hang. With a new camera / bent
// elbows / dumbbells at the waist, the real hang is often much higher on
// screen — WAIT_DOWN never clears and activity stays "not exercising".
// These helpers seed from a visible hang and keep raising rest to the deepest
// hang seen so far.

import { clamp } from './math.js';

export const HANG_SEED_MIN_DY = 0.35;

export const RAISE_REST = {
  elbow: { min: 0.25, max: 1.6 },
  wrist: { min: 0.55, max: 2.6 },
};

export const CURL_REST = {
  span: { min: 0.4, max: 1.6, seedMin: 0.35 },
  elbow: { min: 0.2, max: 1.0, seedMin: 0.2 },
};

export const ROW_REST = {
  depth: { min: 0.25, max: 1.2, seedMin: 0.25 },
  wristDepth: { min: 0.35, max: 2.2, seedMin: 0.35 },
};

export function newBilateralHangPeak(fields = ['elbow', 'wrist']) {
  const peak = {};
  for (const f of fields) peak[f] = { left: -Infinity, right: -Infinity };
  return peak;
}

export function newRowHangPeak() {
  return { depth: -Infinity, wristDepth: -Infinity };
}

/** Prefer a visible hang dy; otherwise keep the exercise default. */
export function seedRestDy(dy, defaultVal, range, seedMin = HANG_SEED_MIN_DY) {
  if (dy == null || !Number.isFinite(dy) || dy < seedMin) {
    return clamp(defaultVal, range.min, range.max);
  }
  return clamp(dy, range.min, range.max);
}

function bumpPeak(peakMap, side, value) {
  if (value == null || !Number.isFinite(value)) return;
  if (value > peakMap[side]) peakMap[side] = value;
}

function applyPeak(peakMap, side, target, range, seedMin = HANG_SEED_MIN_DY) {
  const peak = peakMap[side];
  if (!(peak >= seedMin)) return;
  target[side] = clamp(peak, range.min, range.max);
}

/** Provisional restElbow / restWrist for front + lateral raise. */
export function provisionalRaiseRest(g, cfg) {
  const eDef = cfg.rest_elbow_default;
  const wDef = cfg.rest_wrist_default;
  return {
    restElbow: {
      left: seedRestDy(g?.left?.elbowDy, eDef, RAISE_REST.elbow),
      right: seedRestDy(g?.right?.elbowDy, eDef, RAISE_REST.elbow),
    },
    restWrist: {
      left: seedRestDy(g?.left?.wristDy, wDef, RAISE_REST.wrist),
      right: seedRestDy(g?.right?.wristDy, wDef, RAISE_REST.wrist),
    },
  };
}

/** Learn raise rest heights from the deepest hang seen this session. */
export function adaptRaiseHangRest(calib, hangPeak, g) {
  if (!calib?.restElbow || !calib?.restWrist || !g || !hangPeak) return;
  for (const side of ['left', 'right']) {
    const a = g[side];
    if (!a?.ok) continue;
    bumpPeak(hangPeak.elbow, side, a.elbowDy);
    bumpPeak(hangPeak.wrist, side, a.wristDy);
    applyPeak(hangPeak.elbow, side, calib.restElbow, RAISE_REST.elbow);
    applyPeak(hangPeak.wrist, side, calib.restWrist, RAISE_REST.wrist);
  }
}

/** Clamp raise rest samples (stance calib or median). */
export function clampRaiseRestSample(elbowDy, wristDy) {
  return {
    elbow: clamp(elbowDy, RAISE_REST.elbow.min, RAISE_REST.elbow.max),
    wrist: clamp(wristDy, RAISE_REST.wrist.min, RAISE_REST.wrist.max),
  };
}

/** Provisional curl restSpan / restElbow from a visible hang. */
export function provisionalCurlRest(g, cfg) {
  const spanDef = cfg.rest_span_default ?? 1.05;
  const elbowDef = cfg.rest_elbow_default ?? 0.6;
  return {
    restSpan: {
      left: seedRestDy(g?.left?.span, spanDef, CURL_REST.span, CURL_REST.span.seedMin),
      right: seedRestDy(g?.right?.span, spanDef, CURL_REST.span, CURL_REST.span.seedMin),
    },
    restElbow: {
      left: seedRestDy(g?.left?.elbowDy, elbowDef, CURL_REST.elbow, CURL_REST.elbow.seedMin),
      right: seedRestDy(g?.right?.elbowDy, elbowDef, CURL_REST.elbow, CURL_REST.elbow.seedMin),
    },
  };
}

/** Learn curl rest span / elbow from deepest hang. */
export function adaptCurlHangRest(calib, hangPeak, g) {
  if (!calib?.restSpan || !calib?.restElbow || !g || !hangPeak) return;
  for (const side of ['left', 'right']) {
    const a = g[side];
    if (!a?.ok) continue;
    bumpPeak(hangPeak.span, side, a.span);
    bumpPeak(hangPeak.elbow, side, a.elbowDy);
    applyPeak(hangPeak.span, side, calib.restSpan, CURL_REST.span, CURL_REST.span.seedMin);
    applyPeak(hangPeak.elbow, side, calib.restElbow, CURL_REST.elbow, CURL_REST.elbow.seedMin);
  }
}

/** Learn row hang depths from the working arm. */
export function adaptRowHangRest(calib, hangPeak, g) {
  const a = g?.arm;
  if (!calib || !a?.ok || !hangPeak) return;
  if (a.depth != null && Number.isFinite(a.depth) && a.depth > hangPeak.depth) {
    hangPeak.depth = a.depth;
  }
  if (hangPeak.depth >= ROW_REST.depth.seedMin) {
    calib.restDepth = clamp(hangPeak.depth, ROW_REST.depth.min, ROW_REST.depth.max);
  }
  if (a.wristOk && a.wristDepth != null && Number.isFinite(a.wristDepth)) {
    if (a.wristDepth > hangPeak.wristDepth) hangPeak.wristDepth = a.wristDepth;
    if (hangPeak.wristDepth >= ROW_REST.wristDepth.seedMin) {
      calib.restWristDepth = clamp(
        hangPeak.wristDepth,
        ROW_REST.wristDepth.min,
        ROW_REST.wristDepth.max,
      );
    }
  }
}
