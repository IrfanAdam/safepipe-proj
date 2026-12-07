// tests/ring2-sound.test.js — Phase 05 Task 30 gesture-gated audio + mute.
//
// Pins the three binding audio rules against a fake AudioContext:
//  - nothing is created or scheduled before a user gesture (arm()),
//  - every voice (confirm/chime/pulse) sounds only when armed and unmuted,
//  - mute silences all voices AND tactile feedback, and the HUD SOUND label
//    reflects the engine's real state (no label-only toggle survives).
// Also pins graceful fallback when WebAudio / navigator.vibrate is absent.
//
// [plan:2026-10-13_233337-ops3d-twin-work.md#phase-05]

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createSoundEngine, VOICE_NAMES } from '../src/ring2/sound.js';

class FakeParam {
  constructor(v = 0) {
    this.value = v;
    this.calls = [];
  }
  setValueAtTime(v, t) { this.value = v; this.calls.push(['set', v, t]); return this; }
  exponentialRampToValueAtTime(v, t) { this.value = v; this.calls.push(['exp', v, t]); return this; }
  cancelScheduledValues(t) { this.calls.push(['cancel', t]); return this; }
}

class FakeOscillator {
  constructor(ctx) {
    this.ctx = ctx;
    this.type = 'sine';
    this.frequency = new FakeParam(440);
    this.started = null;
    this.stopped = null;
  }
  connect() { return this; }
  disconnect() {}
  start(t) { this.started = t; }
  stop(t) { this.stopped = t; }
}

class FakeGain {
  constructor() {
    this.gain = new FakeParam(1);
    this.connected = null;
  }
  connect(node) { this.connected = node; return this; }
  disconnect() {}
}

class FakeAudioContext {
  static instances = [];
  constructor() {
    this.state = 'suspended';
    this.currentTime = 1.5;
    this.destination = { name: 'destination' };
    this.oscillators = [];
    this.gains = [];
    this.resumes = 0;
    this.closed = false;
    FakeAudioContext.instances.push(this);
  }
  createOscillator() {
    const o = new FakeOscillator(this);
    this.oscillators.push(o);
    return o;
  }
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  resume() {
    this.resumes += 1;
    this.state = 'running';
    return Promise.resolve();
  }
  close() {
    this.closed = true;
    this.state = 'closed';
    return Promise.resolve();
  }
}

const reset = () => { FakeAudioContext.instances = []; };
const lastCtx = () => FakeAudioContext.instances.at(-1);

test('no context exists and no voice sounds before a gesture', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  assert.deepEqual(snd.voiceNames, ['confirm', 'chime', 'pulse']);
  assert.equal(snd.isArmed(), false);
  for (const voice of VOICE_NAMES) assert.equal(snd.play(voice), 0);
  assert.equal(FakeAudioContext.instances.length, 0, 'AudioContext never constructed pre-gesture');
  assert.equal(snd.audioLive(), false);
  assert.equal(snd.tactile(), false, 'haptics also wait for the gesture');
  snd.dispose();
});

test('arm() constructs + resumes the context and reports live audio', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  assert.equal(snd.arm(), true);
  const ctx = lastCtx();
  assert.ok(ctx, 'context created on gesture');
  assert.equal(ctx.resumes, 1, 'suspended context resumed');
  assert.equal(snd.isArmed(), true);
  assert.equal(snd.audioLive(), true);
  snd.arm(); // idempotent
  assert.equal(FakeAudioContext.instances.length, 1, 'one context per engine');
  snd.dispose();
  assert.equal(ctx.closed, true);
});

test('each voice schedules its notes only after the gesture', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  snd.arm();
  const ctx = lastCtx();

  assert.equal(snd.play('confirm'), 2);
  assert.equal(ctx.oscillators.length, 2);
  assert.deepEqual(ctx.oscillators.map((o) => o.type), ['sine', 'sine']);
  assert.equal(ctx.oscillators[0].frequency.calls[0][1], 660);
  assert.equal(ctx.oscillators[1].frequency.calls[0][1], 880);

  assert.equal(snd.play('chime'), 3);
  assert.equal(ctx.oscillators.length, 5);

  assert.equal(snd.play('pulse'), 1);
  assert.equal(ctx.oscillators.length, 6);
  const pulse = ctx.oscillators.at(-1);
  assert.equal(pulse.type, 'triangle');
  assert.deepEqual(pulse.frequency.calls.at(-1).slice(0, 2), ['exp', 90]);

  assert.equal(snd.play('unknown'), 0, 'unknown voice is silent');
  assert.equal(ctx.oscillators.length, 6);
  snd.dispose();
});

test('mute covers every voice, including chime tails, and blocks tactile', () => {
  reset();
  const vibrations = [];
  const nav = { vibrate: (p) => { vibrations.push(p); return true; } };
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: nav });
  snd.arm();
  const ctx = lastCtx();
  assert.equal(snd.play('confirm'), 2);
  assert.equal(snd.tactile(10), true);
  assert.equal(vibrations.length, 1);

  assert.equal(snd.setMuted(true), true);
  assert.equal(snd.isMuted(), true);
  assert.equal(snd.audioLive(), false);
  const master = ctx.gains[0];
  assert.equal(master.gain.value, 0, 'master gain dropped to 0 — ringing tails die too');

  const before = ctx.oscillators.length;
  for (const voice of VOICE_NAMES) assert.equal(snd.play(voice), 0);
  assert.equal(ctx.oscillators.length, before, 'no voice schedules while muted');
  assert.equal(snd.tactile(10), false);
  assert.equal(vibrations.length, 1, 'no vibration while muted');

  assert.equal(snd.setMuted(false), false);
  assert.equal(master.gain.value, 0.15);
  assert.equal(snd.play('pulse'), 1);
  assert.equal(snd.tactile(10), true);
  snd.dispose();
});

test('missing WebAudio degrades to a silent no-op', () => {
  const snd = createSoundEngine({ AudioContext: null, navigator: {} });
  assert.equal(snd.arm(), false);
  assert.equal(snd.audioLive(), false);
  assert.equal(snd.play('chime'), 0);
  assert.doesNotThrow(() => snd.setMuted(true));
  assert.doesNotThrow(() => snd.dispose());
});

test('missing navigator.vibrate degrades to a silent no-op', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  snd.arm();
  assert.equal(snd.tactile(), false);
  assert.doesNotThrow(() => snd.tactile());
  snd.dispose();
});

/* ---- HUD SOUND row is bound to real engine state ---------------------- */

class FakeClassList {
  constructor() { this._s = new Set(); }
  add(...c) { for (const x of c) this._s.add(x); }
  remove(...c) { for (const x of c) this._s.delete(x); }
  contains(c) { return this._s.has(c); }
  toggle(c, force) {
    if (force === undefined) {
      if (this._s.has(c)) { this._s.delete(c); return false; }
      this._s.add(c);
      return true;
    }
    if (force) this._s.add(c); else this._s.delete(c);
    return force;
  }
}

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._text = '';
    this._listeners = {};
  }
  set className(v) {
    this.classList = new FakeClassList();
    for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  get className() { return ''; }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  addEventListener(t, fn) { (this._listeners[t] ??= []).push(fn); }
  removeEventListener() {}
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  click() { (this._listeners.click ?? []).forEach((fn) => fn()); }
}

const findByClass = (root, cls) => {
  if (root.classList?.contains(cls)) return root;
  for (const c of root.children ?? []) {
    const hit = findByClass(c, cls);
    if (hit) return hit;
  }
  return null;
};

let buildOverlays;
const keyListeners = {};

before(async () => {
  globalThis.document = {
    createElement: (tag) => new FakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    fullscreenElement: null,
  };
  globalThis.window = {
    addEventListener: (t, fn) => { (keyListeners[t] ??= []).push(fn); },
    removeEventListener: () => {},
  };
  ({ buildOverlays } = await import('../src/ring2/hud-overlays.js'));
});

const pressM = () => {
  for (const fn of keyListeners.keydown ?? []) fn({ key: 'm', target: { tagName: 'BODY' } });
};

test('SOUND row follows the engine: M mutes every voice, second M restores', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  snd.arm();
  const root = new FakeEl('div');
  const o = buildOverlays(root, {
    onMute: (next) => snd.setMuted(next),
    getMuted: () => snd.isMuted(),
  });
  assert.equal(o.els.muteBtn.textContent, 'SOUND · ON');
  assert.equal(o.els.muteBtn.attributes['aria-pressed'], 'false');

  pressM();
  assert.equal(snd.isMuted(), true, 'M reached the real engine');
  assert.equal(o.els.muteBtn.textContent, 'SOUND · OFF');
  assert.equal(o.els.muteBtn.attributes['aria-pressed'], 'true');
  assert.equal(snd.play('chime'), 0);

  pressM();
  assert.equal(snd.isMuted(), false);
  assert.equal(o.els.muteBtn.textContent, 'SOUND · ON');
  assert.equal(o.els.muteBtn.attributes['aria-pressed'], 'false');
  assert.equal(snd.play('chime'), 3);
  o.dispose();
  snd.dispose();
});

test('SOUND row seeds from live engine state, not a hardcoded ON', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  snd.arm();
  snd.setMuted(true);
  const root = new FakeEl('div');
  const o = buildOverlays(root, {
    onMute: (next) => snd.setMuted(next),
    getMuted: () => snd.isMuted(),
  });
  assert.equal(o.els.muteBtn.textContent, 'SOUND · OFF');
  assert.equal(o.els.muteBtn.attributes['aria-pressed'], 'true');
  o.dispose();
  snd.dispose();
});

test('SOUND click path (not just M) also drives the engine', () => {
  reset();
  const snd = createSoundEngine({ AudioContext: FakeAudioContext, navigator: {} });
  snd.arm();
  const root = new FakeEl('div');
  const o = buildOverlays(root, {
    onMute: (next) => snd.setMuted(next),
    getMuted: () => snd.isMuted(),
  });
  o.els.muteBtn.click();
  assert.equal(snd.isMuted(), true);
  assert.equal(o.els.muteBtn.textContent, 'SOUND · OFF');
  o.dispose();
  snd.dispose();
});

test('findByClass helper is sane (guards the DOM walk above)', () => {
  const a = new FakeEl('div');
  a.className = 'x';
  const b = new FakeEl('span');
  b.className = 'y';
  a.appendChild(b);
  assert.equal(findByClass(a, 'y'), b);
});
