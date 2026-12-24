// Fingers and pens on the image. Neuroglancer gives one finger the depth: it changes the plane. In Annotate, and while two images are aligned, one
// finger (or a pen) does what the mouse does with the chosen tool, and two fingers move and zoom the image. The handlers of the tools stay as they
// are: this file sends them mouse events. Nothing is sent before it is clear that no second finger comes, so a gesture never leaves a point.
//
//   tap         a press and a release where the finger was lifted; a second tap at the same place soon after it: a double click
//   drag        a press where the finger came down, moves, a release. With `taps()` (points are being placed) a drag only shows where the point will be
//   two fingers Neuroglancer's own gesture (or, with `own` false, wheel events), until all fingers are off
//   a pen       draws. While it is in use fingers do not: the hand that rests is left out, and after it a finger moves the image
const MOVE_PX = 6, STROKE_PX = 30, DOUBLE_MS = 400, DOUBLE_PX = 24, PALM_MS = 600, PEN_MS = 60000, PEN_LOST_MS = 5000, PEN_HELD_MS = 30000, TURN = 0.35;

/**
 * on(target, at): what a finger does there: null (Neuroglancer's own touch), or { pan, taps, tap, own }: pan: it moves the image, taps: each tap is a
 * point, tap: a tap is a click although a drag moves the image, own: two fingers are Neuroglancer's, two(from, to): two fingers moved; x, y: their middle, d: how far apart. reach(kind): the pointer is a 'touch', 'pen' or 'mouse'. drop(): give up the stroke or drag that began.
 * hand(on): a drag moves the image, whatever the tool. afterPen(): a finger moves the image now only because a pen was used.
 */
export function installTouch({ on, reach = () => {}, drop = () => {}, hand = () => {}, afterPen = () => {}, win = window }) {
  const fingers = new Map();                                                      // the touches on an image, by pointer id: where they are
  let first = null, gesture = null, tap = null, pen = null, penAt = -Infinity;
  const stop = (ev) => { ev.preventDefault(); ev.stopImmediatePropagation(); };
  const send = (type, p, buttons, more = {}) => p.target.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, view: win, clientX: p.x, clientY: p.y, button: 0, buttons, ...more }));
  const mine = (ev) => ev.pointerType === 'touch' || ev.pointerType === 'pen';
  /** Neuroglancer's own drag hears the pointer itself: it ends here */
  const giveUp = () => { drop(); hand(false); win.document.dispatchEvent(new win.PointerEvent('pointercancel', { bubbles: true, clientX: first.x, clientY: first.y })); };
  const far = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  const resting = () => pen !== null || performance.now() - penAt < PALM_MS;      // a hand on the glass
  /** An image that is built again while something is on it never tells of the lift. What was begun then is given up. */
  const lost = () => { if (first && first.sent) giveUp(); else if (first) hand(false); first = null; gesture = null; };

  win.addEventListener('pointerdown', (ev) => {
    if (!mine(ev)) { if (ev.pointerType === 'mouse' && ev.isTrusted) reach('mouse'); return; }
    const does = on(ev.target, { x: ev.clientX, y: ev.clientY, kind: ev.pointerType }); if (!does) return;
    ev.preventDefault();                                                         // no mouse events of the browser's own after it
    const p = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, target: ev.target, down: { x: ev.clientX, y: ev.clientY }, sent: false, does };
    // a pen on the glass is not silent for long; within a stroke it may be held still while one looks
    if (pen !== null && performance.now() - penAt > (first && first.id === pen && first.sent ? PEN_HELD_MS : PEN_LOST_MS)) { lost(); pen = null; }
    if (ev.pointerType === 'touch' && ev.isPrimary) { fingers.clear(); if (pen === null) lost(); }   // the only finger: no lift of an earlier one can come
    if (ev.pointerType === 'pen') {
      if (first && first.sent) giveUp(); if (gesture) gesture = null; for (const f of fingers.values()) f.palm = true;
      pen = ev.pointerId; penAt = performance.now(); reach('pen'); first = p; return;
    }
    // of an image that is gone by then only the touched element itself hears of the lift
    for (const type of ['touchend', 'touchcancel']) ev.target.addEventListener(type, () => {
      if (p.target.isConnected || fingers.get(p.id) !== p) return; fingers.delete(p.id); if (pen === null) lost();
    }, { once: true });
    if (resting()) { p.palm = true; fingers.set(p.id, p); return; }
    fingers.set(p.id, p); const live = [...fingers.values()].filter((f) => !f.palm); reach('touch');
    if (live.length === 1) { first = p; if (!does.pan && performance.now() - penAt < PEN_MS) { p.does = { ...does, pan: true, taps: false }; afterPen(); } return; }
    if (first && first.sent && !first.does.pan && first.far > STROKE_PX) { p.palm = true; return; }   // well into a stroke: the second touch is a hand, not a gesture
    if (first && first.sent) giveUp();
    first = null; tap = null; gesture = { own: does.own, two: does.two, at: null, turn: 0 };
  }, true);

  win.addEventListener('pointermove', (ev) => {
    if (!mine(ev)) return;
    if (ev.pointerType === 'pen') penAt = performance.now();                      // also when it is near the glass
    const f = fingers.get(ev.pointerId); if (f) Object.assign(f, { x: ev.clientX, y: ev.clientY });
    if (gesture && !gesture.own) { wheel(); return; }
    const p = first; if (!p || p.id !== ev.pointerId) return;
    p.x = ev.clientX; p.y = ev.clientY; p.far = Math.max(p.far || 0, far(p, p.down));
    if (p.does.taps) { send('mousemove', p, 0); return; }
    if (!p.sent) {
      if (p.far < MOVE_PX) return;
      p.sent = true; if (p.does.pan && p.does.own) hand(true); send('mousedown', { ...p, ...p.down }, 1, p.does.pan ? { shiftKey: !p.does.own } : {});
    }
    if (!p.does.pan || !p.does.own) for (const e of (ev.getCoalescedEvents && ev.getCoalescedEvents().length ? ev.getCoalescedEvents() : [ev])) send('mousemove', { ...p, x: e.clientX, y: e.clientY }, 1);   // Neuroglancer's own drag hears the pointer itself
  }, true);

  const up = (ev) => {
    if (!mine(ev)) return;
    const cancelled = ev.type === 'pointercancel', p = first && first.id === ev.pointerId ? first : null; fingers.delete(ev.pointerId);
    if (pen === ev.pointerId) { pen = null; penAt = performance.now(); }
    if (gesture) { gesture.at = null; if (![...fingers.values()].some((f) => !f.palm)) gesture = null; return; }
    if (!p) return; first = null;
    if (cancelled) { drop(); hand(false); return; }
    p.x = ev.clientX; p.y = ev.clientY;
    if (p.sent) { if (!p.does.pan || !p.does.own) send('mouseup', p, 0); hand(false); tap = null; return; }
    if (p.does.pan && p.does.own && !p.does.tap) return;
    const now = performance.now(), again = tap && now - tap.t < DOUBLE_MS && far(tap, p) < DOUBLE_PX;
    if (again) { send('dblclick', { ...p, x: tap.x, y: tap.y }, 0); tap = null; return; }
    send('mousemove', p, 0); send('mousedown', p, 1); send('mouseup', p, 0); tap = { x: p.x, y: p.y, t: now };
  };
  win.addEventListener('pointerup', up, true); win.addEventListener('pointercancel', up, true);

  // two fingers that zoom always turn a little: the image turns only when they mean it
  win.addEventListener('action:rotate-in-plane-via-touchrotate', (ev) => {
    if (!gesture || !ev.detail) return; const d = ev.detail.angle - ev.detail.prevAngle; gesture.turn += Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(gesture.turn) > TURN) gesture.turns = true; if (!gesture.turns) ev.stopImmediatePropagation();
  }, true);

  /** two fingers where Neuroglancer's gesture does not apply: scrolling moves, and scrolling with Ctrl zooms */
  function wheel() {
    const [a, b] = [...fingers.values()].filter((f) => !f.palm); if (!b) return;
    const at = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, far(a, b)) }, was = gesture.at; gesture.at = at; if (!was) return; if (gesture.two) return gesture.two(was, at);
    const go = (o) => a.target.dispatchEvent(new win.WheelEvent('wheel', { bubbles: true, cancelable: true, view: win, clientX: at.x, clientY: at.y, ...o }));
    go({ deltaX: was.x - at.x, deltaY: was.y - at.y }); if (at.d !== was.d) go({ deltaY: 100 * Math.log(was.d / at.d), ctrlKey: true });
  }

  // Neuroglancer listens to touch events: it gets those of two fingers, and no others
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) win.addEventListener(type, (ev) => {
    if (!on(ev.target)) return;
    if (gesture && gesture.own && (type === 'touchend' || ev.targetTouches.length === 2)) return;
    stop(ev);
  }, { capture: true, passive: false });
}
