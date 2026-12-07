// safepipe changelog — cursor tooltip paint · [plan:2026-12-07_134600-changelog-ds-parity.md#phase-1]
// Pure-ish, no state. Extracted from changelog-events.js (budget split — peer
// seam: crm_proj src/pitch/changelog/cursor-tip.js). Owns tip text + viewport-
// clamped placement only; hover routing (timeline pop handoff, today-line,
// touch guards) and listeners stay in changelog-events.js.
export const TIP_PAD = 14;
export const placeTip = (tip, cx, cy, pad = TIP_PAD) => {
  let x = cx + pad, y = cy + pad;
  let r = { width: 0, height: 0 };
  try { r = tip.getBoundingClientRect(); } catch { /* node probes: no layout */ }
  const vw = typeof innerWidth !== 'undefined' ? innerWidth : 800;
  const vh = typeof innerHeight !== 'undefined' ? innerHeight : 600;
  if (x + r.width > vw - 8) x = cx - r.width - pad;
  if (y + r.height > vh - 8) y = cy - r.height - pad;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
};
export const showTip = (tip, text, cx, cy) => {
  const inner = tip.querySelector('.ds-cursor-tip__text') || tip;
  inner.textContent = text; tip.hidden = false;
  placeTip(tip, cx, cy);
};
export const hideTipEl = (tip) => { if (tip) tip.hidden = true; };
