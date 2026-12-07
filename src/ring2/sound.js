/* Safepipe Ops3D Ring-2 — src/ring2/sound.js (Phase 05, Task 30).
 *
 * Gesture-gated WebAudio feedback for the shipped twin. Three voices —
 * `confirm` (rising two-tone), `chime` (short major arpeggio) and `pulse`
 * (low thump) — synth only, no assets, master gain 0.15.
 *
 * HARD RULES (binding):
 *  - No AudioContext is constructed and no oscillator is scheduled before a
 *    real user gesture. `play()` on an unarmed engine is a silent no-op; only
 *    `arm()` (called from the page's pointerdown/keydown listeners) creates
 *    or resumes the context.
 *  - `setMuted(true)` silences EVERY voice, including a chime already ringing
 *    (master gain drops to 0, so tails die too) and the tactile channel.
 *  - Missing WebAudio / navigator.vibrate degrades to a silent no-op — never
 *    a throw, never a page error.
 *
 * Node-testable: pass `{ AudioContext, navigator, masterGain }` to inject a
 * fake. No window/three/map access at import time.
 *
 * createSoundEngine(opts) -> {
 *   arm, play, setMuted, isMuted, isArmed, audioLive, tactile, dispose,
 *   voiceNames,
 * }
 *
 * [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]
 */

export const MASTER_GAIN = 0.15;
export const VIBRATION_MS = 12;

/* Voice recipes: each note is {f, d, t, v, at?, slideTo?} — frequency (Hz),
 * duration (s), oscillator type, peak gain, start offset (s), glide target. */
const VOICES = Object.freeze({
  confirm: Object.freeze([
    Object.freeze({ f: 660, d: 0.07, t: 'sine', v: 0.55 }),
    Object.freeze({ f: 880, d: 0.09, t: 'sine', v: 0.5, at: 0.075 }),
  ]),
  chime: Object.freeze([
    Object.freeze({ f: 523.25, d: 0.42, t: 'sine', v: 0.42 }),
    Object.freeze({ f: 659.25, d: 0.42, t: 'sine', v: 0.36, at: 0.06 }),
    Object.freeze({ f: 783.99, d: 0.5, t: 'sine', v: 0.3, at: 0.12 }),
  ]),
  pulse: Object.freeze([
    Object.freeze({ f: 140, d: 0.18, t: 'triangle', v: 0.7, slideTo: 90 }),
  ]),
});

export const VOICE_NAMES = Object.freeze(Object.keys(VOICES));

/** Lazy host lookup so importing this module never touches window. */
function hostEnv() {
  if (typeof window !== 'undefined' && window) return window;
  if (typeof globalThis !== 'undefined') return globalThis;
  return null;
}

function hostNavigator() {
  if (typeof navigator !== 'undefined' && navigator) return navigator;
  return hostEnv()?.navigator ?? null;
}

export function createSoundEngine(opts = {}) {
  const env = opts.env ?? hostEnv();
  const nav = opts.navigator ?? hostNavigator();
  const AC = opts.AudioContext ?? env?.AudioContext ?? env?.webkitAudioContext ?? null;
  const masterGain = Number.isFinite(opts.masterGain) ? opts.masterGain : MASTER_GAIN;

  let ctx = null;
  let master = null;
  let armed = false;
  let muted = false;
  let disposed = false;

  const resumeIfSuspended = () => {
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch { /* a refused resume leaves the engine silent, never fatal */ }
  };

  /** Call from a real user gesture (pointerdown/keydown/click). Idempotent. */
  function arm() {
    if (disposed) return false;
    armed = true; // a gesture happened even when WebAudio is unavailable
    if (ctx) {
      resumeIfSuspended();
      return audioLive();
    }
    if (!AC) return false;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : masterGain;
      master.connect(ctx.destination);
    } catch {
      ctx = null;
      master = null;
      return false;
    }
    resumeIfSuspended();
    return audioLive();
  }

  function tone(note, base) {
    if (!ctx || !master) return false;
    const t0 = base + (note.at ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = note.t;
    osc.frequency.setValueAtTime(note.f, t0);
    if (note.slideTo) osc.frequency.exponentialRampToValueAtTime(note.slideTo, t0 + note.d);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(note.v, 0.0001), t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + note.d);
    osc.connect(g);
    g.connect(master);
    osc.start(t0);
    osc.stop(t0 + note.d + 0.02);
    return true;
  }

  /** Play a named voice. Returns the note count actually scheduled (0 when
   * unarmed/muted/unavailable) — tests read this, callers can ignore it. */
  function play(name) {
    if (disposed || muted || !armed || !ctx || !master) return 0;
    const notes = VOICES[name];
    if (!notes) return 0;
    // A browser may suspend the context between gestures (tab background).
    resumeIfSuspended();
    const base = Number.isFinite(ctx.currentTime) ? ctx.currentTime : 0;
    let n = 0;
    for (const note of notes) {
      try {
        if (tone(note, base)) n += 1;
      } catch { /* one failed note never kills the voice */ }
    }
    return n;
  }

  function setMuted(next) {
    muted = !!next;
    if (master) {
      try {
        master.gain.cancelScheduledValues?.(0);
        master.gain.value = muted ? 0 : masterGain;
      } catch { /* gain ramp is best-effort */ }
    }
    return muted;
  }

  /** Haptics where supported; silent no-op elsewhere. Mute covers this too. */
  function tactile(pattern = VIBRATION_MS) {
    if (disposed || muted || !armed) return false;
    const vibrate = nav?.vibrate;
    if (typeof vibrate !== 'function') return false;
    try {
      return !!vibrate.call(nav, pattern);
    } catch {
      return false;
    }
  }

  function audioLive() {
    return !!armed && !muted && !!ctx && ctx.state === 'running';
  }

  function dispose() {
    disposed = true;
    try {
      if (ctx && typeof ctx.close === 'function') {
        const p = ctx.close();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch { /* closing a dead context is fine */ }
    ctx = null;
    master = null;
  }

  return {
    arm,
    play,
    setMuted,
    isMuted: () => muted,
    isArmed: () => armed,
    audioLive,
    tactile,
    dispose,
    voiceNames: VOICE_NAMES,
  };
}
