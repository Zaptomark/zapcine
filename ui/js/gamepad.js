// B5: Native Xbox & DualSense Gamepad Couch-Mode Controller
import { state, toast } from './store.js';
import { api } from './api.js';
import { isPlayerActive, stopPlayerAndExit } from './player.js';

let running = false;
let lastNavAt = 0;
let prevButtons = [];
let focusIdx = -1;

function getFocusableElements() {
  const modal = document.getElementById('modal-root');
  const drawer = document.getElementById('watch-drawer');
  let scope = document.querySelector('.view.active') || document.body;
  if (modal && !modal.classList.contains('hidden')) scope = modal;
  else if (drawer && !drawer.classList.contains('hidden')) scope = drawer;

  return [...scope.querySelectorAll('button:not([disabled]), .poster-card, .stream-card, .ep-card, .sub-item, .bento-side, .shader-card')]
    .filter(el => el.offsetParent !== null);
}

function setGamepadFocus(el) {
  document.querySelectorAll('.gp-focused').forEach(x => x.classList.remove('gp-focused'));
  if (!el) return;
  el.classList.add('gp-focused');
  el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
}

function loop() {
  if (!running) return;
  requestAnimationFrame(loop);
  if (!state.config.gamepadMode) return;

  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const gp = Array.from(pads).find(Boolean);
  if (!gp) return;

  const now = performance.now();
  const pressed = (i) => Boolean(gp.buttons[i]?.pressed);
  const justPressed = (i) => pressed(i) && !prevButtons[i];

  const lx = gp.axes[0] || 0;
  const ly = gp.axes[1] || 0;

  if (isPlayerActive()) {
    // Player couch controls: A=Play/Pause, B=Exit, LB/LT=-10s, RB/RT=+10s, D-pad Up/Down=Vol
    if (justPressed(0) || justPressed(9)) {
      document.getElementById('p-play-btn')?.click();
    } else if (justPressed(1)) {
      stopPlayerAndExit();
    } else if (justPressed(4) || justPressed(6) || justPressed(14)) {
      api.mpvSeek(-10, false).catch(() => {});
    } else if (justPressed(5) || justPressed(7) || justPressed(15)) {
      api.mpvSeek(10, false).catch(() => {});
    } else if (justPressed(12)) {
      api.mpvSet('volume', 110).catch(() => {});
    } else if (justPressed(13)) {
      api.mpvSet('volume', 70).catch(() => {});
    }
  } else {
    const items = getFocusableElements();
    if (items.length && now - lastNavAt > 170) {
      if (pressed(15) || lx > 0.55) {
        focusIdx = (focusIdx + 1) % items.length;
        setGamepadFocus(items[focusIdx]);
        lastNavAt = now;
      } else if (pressed(14) || lx < -0.55) {
        focusIdx = (focusIdx - 1 + items.length) % items.length;
        setGamepadFocus(items[focusIdx]);
        lastNavAt = now;
      } else if (pressed(13) || ly > 0.55) {
        focusIdx = Math.min(items.length - 1, focusIdx + 4);
        setGamepadFocus(items[focusIdx]);
        lastNavAt = now;
      } else if (pressed(12) || ly < -0.55) {
        focusIdx = Math.max(0, focusIdx - 4);
        setGamepadFocus(items[focusIdx]);
        lastNavAt = now;
      }
    }
    if (justPressed(0) && items[focusIdx]) {
      items[focusIdx].click();
    }
    if (justPressed(1)) {
      document.getElementById('btn-back')?.click();
    }
  }

  prevButtons = gp.buttons.map(b => b.pressed);
}

export function initGamepadSupport() {
  if (running) return;
  running = true;
  window.addEventListener('gamepadconnected', (e) => {
    toast(`🎮 Gamepad bağlandı (Koltuk Modu): ${e.gamepad.id.slice(0, 32)}`);
  });
  requestAnimationFrame(loop);
}
