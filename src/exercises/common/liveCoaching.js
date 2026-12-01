// Shared live-workout coaching rules used by every rep exercise.
//
// 1. Mistake coaching (voice + on-screen text) starts only AFTER the first
//    completed rep. Rep 1 is for counting / form capture only; coaching
//    begins on the next rep.
// 2. At most one mistake text cue is shown at a time (canvas + AI coach).
// 3. "Rep N" should be spoken as soon as the rep is valid mid-cycle (peak /
//    bottom), not only at lockout — so the line finishes while they complete
//    the second half.
// 4. Soft stance: if the user starts the movement during setup, drop stance
//    and go straight to counting — never wait on stance while they rep.

/** True once at least one rep has finished in this set / session. */
export function mistakesCoachingAllowed(completedReps) {
  return Number(completedReps) >= 1;
}

/** Mistake overlay / voice text only after rep 1 is done. */
export function gatedMistakeText(completedReps, text) {
  if (!mistakesCoachingAllowed(completedReps) || !text) return null;
  return text;
}

/**
 * Build the AI-coach cue list: prefer a single gated mistake, else status.
 * @param {{ status?: string, statusKind?: string, mistakeText?: string|null }} opts
 */
export function buildCoachCues({ status = 'Tracking…', statusKind = 'info', mistakeText = null } = {}) {
  if (mistakeText) {
    return [{ level: 'warn', text: mistakeText }];
  }
  const level = statusKind === 'fail' || statusKind === 'warn' ? 'warn' : 'ok';
  return [{ level, text: status || 'Tracking…' }];
}

/**
 * Speak "Rep N" immediately (cancels softer pending cues). Safe no-op if voice
 * is disabled / missing.
 */
export function announceRepNow(voiceSpeak, n, key) {
  if (typeof voiceSpeak !== 'function' || !(n > 0)) return false;
  return voiceSpeak(`Rep ${n}`, { key: key || `rep_${n}`, cooldownMs: 0, immediate: true });
}
