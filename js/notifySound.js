// The sound of a new message, and its off switch.

(function () {
  'use strict';

  const MUTE_KEY = 'cs-chat-muted';
  let muted = false;
  try {
    muted = localStorage.getItem(MUTE_KEY) === 'true';
  } catch (e) {}

  function isMuted() {
    return muted;
  }
  function setMuted(value) {
    muted = Boolean(value);
    try {
      localStorage.setItem(MUTE_KEY, String(muted));
    } catch (e) {}
  }

  // Synthesized rather than an audio file - a tiny Web Audio chime avoids
  // shipping/loading a binary asset for a two-note pop. Lazily creates the
  // AudioContext on first use (constructing one before any user gesture
  // just gets it created suspended anyway).
  let ctx = null;
  function getCtx() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!ctx) ctx = new AudioCtx();
    // Autoplay policies start new contexts suspended until a user gesture
    // unlocks audio - resume() is a harmless no-op once that's happened.
    if (ctx.state === 'suspended') ctx.resume().catch(function () {});
    return ctx;
  }

  function tone(c, when, freq, duration, gainPeak) {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(gain);
    gain.connect(c.destination);
    const t0 = c.currentTime + when;
    // Quick linear attack then exponential decay - a soft pop, not a click.
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(gainPeak, t0 + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.start(t0);
    osc.stop(t0 + duration + 0.02);
  }

  // Soft two-note upward chime for "new message from someone else" -
  // deliberately short and quiet, closer to iMessage/Slack's ding than
  // anything harsh or attention-grabbing.
  function playMessageReceived() {
    if (muted) return;
    const c = getCtx();
    if (!c) return;
    tone(c, 0, 880.0, 0.16, 0.18); // A5
    tone(c, 0.09, 1318.5, 0.22, 0.16); // E6
  }

  window.CSNotifySound = {
    playMessageReceived: playMessageReceived,
    isMuted: isMuted,
    setMuted: setMuted
  };
})();
