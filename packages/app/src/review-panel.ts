// The review panel for what came with a view and waits for the person: Python code they did not type (issue #67, security review
// M1), and layers that need their consent, with data from other sites, custom shaders or a lot to compute (issue #119, consent.ts).
// One component for every source of such code: Python segmentation layers of a shared link or a project file, code a project file
// offers for the editor, and later peers (#24). A banner says that something is waiting; it never opens anything by itself. Layers
// that need consent are listed first, each with a box to tick, the site and full address or the full shader with the same markers as
// code; "Allow" allows the ticked layers and leaves the others out. For code, the panel, opened from the
// banner, shows each piece of code in full, read-only, with line numbers, its size and SHA-256, and visible markers for
// invisible, bidirectional and control characters (review.ts), and the data each piece of code asks to read (its data scope).
// "Allow on this data until reload" approves the code shown on the data shown with it, for this page load; the same code on other
// or more data is asked about again (review of PR #87). "Ignore" declines it. When the page is framed by another origin, approval
// is refused and the panel says why. While the panel is open it does not change under the pointer: code that arrives meanwhile is
// announced, not shown, and the allow button approves only the code on screen; the person shows the update, and the allow button
// then waits a moment before it takes a click (RUN_HOLD_MS).
// Built into packages/app/site/review.js (scripts/build.mjs). The DOM is built with createElement and textContent only.
import {
  arrivedSince,
  describeScope,
  displayName,
  linePieces,
  scanCode,
  scanWarnings,
  type CodeMark,
  type CodeScan,
  type DataScope,
  type Decision,
  MARK_STAND_IN,
} from './review.js';
import { leftText, waitingText, type ConsentEntry } from './consent.js';

export * from './review.js';
export * from './consent.js';

/** One piece of code waiting for (or past) the person's decision. */
export interface ReviewEntry {
  /** what the decision is about: for layers, this code on this data scope (ApprovalRecord keys); for editor code, its SHA-256 */
  key: string;
  sha256: string;
  code: string;
  decision: Decision;
  /** 'layers': code that builds segmentation layers (allow / Ignore); 'editor': code offered for the Python editor */
  kind: 'layers' | 'editor';
  /** the data the layers read (kind 'layers'); null when their view cannot be read as a scope */
  scope?: DataScope | null;
  /** names of the layers built by this code (kind 'layers') */
  layers: string[];
}

export interface ReviewPanelOptions {
  doc: Document;
  /** the banner is inserted before this element */
  barBefore: Element;
  /** a banner that floats over the page (a page without a layout of ours, such as Neuroglancer's own) */
  floating?: boolean;
  /** what carries the code, as the subject of a sentence: "This link", "The project file x.allineate.zip" */
  source(): string;
  /** the code to show, read on every refresh */
  entries(): ReviewEntry[];
  /** origins of the pages framing this one (foreignAncestors); approval is refused when there is any */
  framedBy(): string[];
  /** approve code that builds layers on its data (by key) for this page load; returns how many layers start to regenerate */
  run(keys: string[]): Promise<number> | number;
  /** decline code that builds layers on its data (by key) */
  ignore(keys: string[]): void;
  /** put offered editor code into the Python editor (it is not run) */
  toEditor(sha256: string): void;
  /** drop offered editor code */
  discard(sha256: string): void;
  /** layers that need consent (consent.ts), read on every refresh */
  consents?(): ConsentEntry[];
  /** the person's answer for the layers shown, by key: these are allowed, those are not */
  consent?(allow: string[], leave: string[]): Promise<unknown> | void;
}

export interface ReviewPanel {
  /** read the entries again and update the banner; an open panel keeps what it shows and says that something changed */
  refresh(): void;
  open(): void;
  close(): void;
  readonly bar: HTMLElement;
  readonly dialog: HTMLDialogElement;
  readonly isOpen: boolean;
}

const STYLE = `
#rv-bar { display:flex; align-items:center; gap:10px; padding:6px 12px; font-size:13px; flex:none; border-bottom:1px solid var(--line,#d9d9d3);
  background:#fff4d6; color:#3a2a00; }
#rv-bar[hidden] { display:none; }
#rv-bar.rv-floating { position:fixed; top:8px; left:50%; transform:translateX(-50%); z-index:10000; max-width:90vw; border:1px solid #b88a00;
  border-radius:8px; box-shadow:0 2px 10px rgba(0,0,0,.35); font:13px/1.4 system-ui,sans-serif; }
#rv-bar[data-state="declined"] { background:var(--panel,#fff); color:var(--muted,#6b6b66); }
#rv-bar span { flex:1; min-width:0; } #rv-bar button { width:auto; margin:0; padding:3px 10px; font:inherit; cursor:pointer; border-radius:6px;
  border:1px solid #b88a00; background:#fff; color:#3a2a00; }
#rv-dialog { width:min(1100px,96vw); max-height:92vh; padding:0; border:1px solid var(--line,#d9d9d3); border-radius:10px;
  background:var(--panel,#fff); color:var(--ink,#1c1c1a); font:14px/1.45 system-ui,sans-serif; }
#rv-dialog::backdrop { background:rgba(0,0,0,.45); }
#rv-dialog .rv-body { padding:14px 18px; overflow:auto; max-height:calc(92vh - 120px); }
#rv-dialog h2 { margin:0 0 6px; font-size:17px; } #rv-dialog h3 { margin:16px 0 4px; font-size:14px; word-break:break-word; }
#rv-dialog .rv-framed { border:1px solid #d33; background:#fde8e8; color:#6b0000; padding:8px 10px; border-radius:6px; margin:8px 0; }
#rv-dialog .rv-meta { margin:2px 0; color:var(--muted,#6b6b66); font-size:12.5px; word-break:break-all; }
#rv-dialog .rv-sha { font:12px ui-monospace,monospace; color:var(--ink,#1c1c1a); }
#rv-dialog .rv-scope { margin:2px 0; font-size:12.5px; word-break:break-all; }
#rv-dialog .rv-state { display:inline-block; margin-left:6px; padding:0 6px; border-radius:8px; border:1px solid currentColor; }
#rv-dialog ul.rv-warn { margin:4px 0; padding-left:20px; color:#a33; font-size:13px; }
#rv-dialog .rv-ok { margin:4px 0; color:var(--muted,#6b6b66); font-size:12.5px; }
#rv-dialog .rv-code { font:12px/1.45 ui-monospace,monospace; background:var(--bg,#f6f6f4); border:1px solid var(--line,#d9d9d3); border-radius:6px;
  max-height:50vh; overflow:auto; padding:4px 0; }
#rv-dialog .rv-line { display:grid; grid-template-columns:4.5em 1.4em 1fr; }
#rv-dialog .rv-no { text-align:right; padding-right:6px; color:var(--muted,#6b6b66); user-select:none; }
#rv-dialog .rv-flag { color:#d33; user-select:none; text-align:center; }
#rv-dialog .rv-tx { white-space:pre-wrap; overflow-wrap:anywhere; tab-size:4; padding-right:8px; }
#rv-dialog .rv-tx, #rv-dialog .rv-tx * { direction:ltr; unicode-bidi:bidi-override; }
#rv-dialog mark.rv-mark { background:#d33; color:#fff; border-radius:3px; padding:0 2px; margin:0 1px; font-size:10.5px; }
#rv-dialog mark.rv-space, #rv-dialog mark.rv-linebreak { background:#d9822b; }
#rv-dialog .rv-na { text-decoration:underline dotted #d33; text-underline-offset:2px; }
#rv-dialog h3 label { display:flex; gap:8px; align-items:baseline; cursor:pointer; color:inherit; font:inherit; }
#rv-dialog h3 input { width:auto; margin:0; flex:none; }
#rv-dialog .rv-all { margin:10px 0 0; } #rv-dialog .rv-all label { display:inline-flex; gap:8px; align-items:baseline; cursor:pointer; color:inherit; }
#rv-dialog .rv-all input { width:auto; margin:0; }
#rv-dialog .rv-part { margin:6px 0 2px; font-size:13px; overflow-wrap:anywhere; }
#rv-dialog .rv-url { font:12px/1.45 ui-monospace,monospace; margin:2px 0; padding:4px 8px; max-height:30vh; overflow:auto; overflow-wrap:anywhere;
  background:var(--bg,#f6f6f4); border:1px solid var(--line,#d9d9d3); border-radius:6px; }
#rv-dialog .rv-url, #rv-dialog .rv-url * { direction:ltr; unicode-bidi:bidi-override; }
#rv-dialog .rv-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; padding:10px 18px; border-top:1px solid var(--line,#d9d9d3); }
#rv-dialog .rv-actions button, #rv-dialog .rv-item button { width:auto; margin:0; padding:5px 12px; }
#rv-dialog .rv-actions .rv-note { flex-basis:100%; color:var(--muted,#6b6b66); font-size:12px; margin:0; }
#rv-dialog .rv-actions .rv-stale { flex-basis:100%; min-height:2.2em; box-sizing:border-box; margin:0; padding:4px 8px; border-radius:6px;
  background:#fff4d6; color:#3a2a00; font-size:13px; }
#rv-dialog .rv-actions .rv-stale.rv-off { visibility:hidden; }
#rv-dialog .rv-actions .rv-stale button { margin-left:8px; }
`;

/** After the panel opens or shows an update, the allow button takes no click for this long (ms): a click meant for what was there lands on nothing. */
export const RUN_HOLD_MS = 1000;
/**
 * How many lines, and how many marked characters, one opening of the panel draws as elements of their own. A link can hold a hundred
 * shaders made of nothing else, which took seconds to draw; what is beyond is shown too, as plain text without numbers and markers.
 */
export const DRAW_LIMIT = 3000;
/** The allow button: what it approves (this code on this data) and for how long (until the page is reloaded). */
export const ALLOW_LABEL = 'Allow on this data until reload';

const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const hexCp = (cp: number) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');

/** Install the banner and the panel in `doc`. The banner is hidden until there is code to review. */
export function installReviewPanel(o: ReviewPanelOptions): ReviewPanel {
  const { doc } = o;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  if (!doc.getElementById('rv-style')) {
    const st = el('style');
    st.id = 'rv-style';
    st.textContent = STYLE;
    doc.head.append(st);
  }
  const bar = el('div');
  bar.id = 'rv-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', o.consents ? 'Parts of this view to review' : 'Python code to review');
  bar.hidden = true;
  if (o.floating) bar.classList.add('rv-floating');
  const barText = el('span');
  barText.setAttribute('role', 'status'); // read out by a screen reader when it changes; the banner takes no focus
  const barReview = el('button', '', 'Review');
  barReview.id = 'rv-bar-review';
  const barClose = el('button', '', '×');
  barClose.title = 'Hide this notice';
  barClose.setAttribute('aria-label', 'Hide this notice');
  bar.append(barText, barReview, barClose);
  o.barBefore.parentNode!.insertBefore(bar, o.barBefore);

  const dialog = el('dialog');
  dialog.id = 'rv-dialog';
  dialog.setAttribute('aria-labelledby', 'rv-title');
  doc.body.append(dialog);

  let shown = ''; // signature of what the panel shows
  let shownEntries: ReviewEntry[] = []; // the entries the open panel shows (the allow button approves these, and only these)
  let shownConsents: ConsentEntry[] = []; // the same for the layers that need consent
  const ticked = new Set<string>(); // the layers ticked in the open panel, by key: none when it opens
  let syncAllow = () => {}; // brings the button for the ticked layers up to date
  let heldUntil = 0; // the allow button takes no click before this time (after the panel opens or shows an update)
  let dismissed = ''; // signature of the declined notice the person hid
  let room = { lines: DRAW_LIMIT, marks: DRAW_LIMIT }; // how many more the panel draws as elements of their own
  /** what carries the code, with hidden and reordering characters of a file name shown as "?" */
  const source = () => displayName(o.source(), 200);
  const scans = new Map<string, CodeScan>();
  const consents = () => o.consents?.() ?? [];
  const scanOf = (e: ReviewEntry) => {
    let s = scans.get(e.sha256);
    if (!s) {
      s = scanCode(e.code);
      scans.set(e.sha256, s);
    }
    return s;
  };
  const signature = (es: ReviewEntry[], cs: ConsentEntry[]) =>
    JSON.stringify([
      o.source(),
      o.framedBy(),
      es.map((e) => [e.key, e.sha256, e.decision, e.kind, e.layers]),
      cs.map((c) => [c.key, c.layer, c.decision]),
    ]);
  const layerCount = (es: ReviewEntry[]) => es.filter((e) => e.kind === 'layers').reduce((n, e) => n + e.layers.length, 0);

  /** what the banner tells the person they did not approve */
  const declinedOf = (es: ReviewEntry[], cs: ConsentEntry[]): [ReviewEntry[], ConsentEntry[]] => [
    es.filter((e) => e.kind === 'layers' && e.decision === 'declined'),
    cs.filter((c) => c.decision === 'declined'),
  ];

  /** show the banner with this text; the banner is there first, since a screen reader reads out only what changes in a visible one */
  function say(text: string) {
    bar.hidden = false;
    if (barText.textContent !== text) barText.textContent = text;
  }

  function renderBar(es: ReviewEntry[], cs: ConsentEntry[]) {
    const pending = es.filter((e) => e.decision === 'pending');
    const waiting = cs.filter((c) => c.decision === 'pending');
    const [declined, left] = declinedOf(es, cs);
    if (pending.length || waiting.length) {
      const n = layerCount(pending);
      const editor = pending.some((e) => e.kind === 'editor');
      const what = [n ? `for ${plural(n, 'layer')}` : '', editor ? `${n ? 'and ' : ''}for the Python editor` : '']
        .filter(Boolean)
        .join(' ');
      say(
        [
          pending.length ? `${source()} carries Python ${what}. Nothing has run.` : '',
          waiting.length ? waitingText(waiting, pending.length ? '' : source()) : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      bar.dataset.state = 'pending';
      barReview.textContent = 'Review';
      barClose.hidden = true;
    } else if ((declined.length || left.length) && dismissed !== signature(declined, left)) {
      const n = layerCount(declined);
      const [stays, them] = n === 1 ? ['that layer stays', 'it'] : ['those layers stay', 'them'];
      say(
        [
          n ? `Python for ${plural(n, 'layer')} was not approved: ${stays} empty and copied links leave ${them} out.` : '',
          left.length ? leftText(left) : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
      bar.dataset.state = 'declined';
      barReview.textContent = 'Review again';
      barClose.hidden = false;
    } else {
      bar.hidden = true;
      barText.textContent = '';
      bar.dataset.state = 'none';
    }
  }

  /** one line of text from outside: its marked characters as markers, never as they are */
  function renderText(into: HTMLElement, text: string, marks: readonly CodeMark[]): HTMLElement {
    const max = room.marks;
    room.marks -= Math.min(max, marks.length);
    for (const p of linePieces(text, marks, max)) {
      if ('text' in p) into.append(doc.createTextNode(p.text));
      else if (p.mark.kind === 'nonascii') {
        const u = el('span', 'rv-na', p.mark.short);
        u.title = p.mark.name;
        into.append(u);
      } else {
        const k = el('mark', `rv-mark rv-${p.mark.kind}`, p.mark.short);
        k.title = p.mark.name;
        k.dataset.cp = hexCp(p.mark.cp);
        into.append(k);
      }
    }
    return into;
  }
  function renderWarnings(s: CodeScan, clean: string): HTMLElement {
    const warn = scanWarnings(s);
    if (!warn.length) return el('p', 'rv-ok', clean);
    const ul = el('ul', 'rv-warn');
    for (const w of warn) ul.append(el('li', '', w));
    return ul;
  }
  /** says what stands for the characters and lines that are past DRAW_LIMIT, when there are any */
  function renderPast(marks: number, lines: number): HTMLElement[] {
    const text = [
      marks
        ? `${marks.toLocaleString('en-US')} marked characters are shown without a marker of their own: each hidden one as ${MARK_STAND_IN}`
        : '',
      lines ? `the last ${lines.toLocaleString('en-US')} lines are shown without numbers` : '',
    ];
    return marks || lines
      ? [el('p', 'rv-ok rv-past', `This is more than the panel can draw one by one: ${text.filter(Boolean).join('; ')}.`)]
      : [];
  }
  const NO_MARKS = 'No invisible, bidirectional or control characters, and no long lines.';
  const sizeOf = (s: CodeScan) => {
    const meta = el('p', 'rv-meta', `${plural(s.lines.length, 'line')} · ${s.bytes.toLocaleString('en-US')} bytes · SHA-256 `);
    meta.append(el('span', 'rv-sha', s.sha256));
    return meta;
  };

  /** the code in full: its box, and a note when a part of it is drawn as plain text */
  function renderCode(s: CodeScan, label: string): HTMLElement[] {
    const box = el('div', 'rv-code');
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', label);
    box.tabIndex = 0;
    const byLine = new Map<number, CodeMark[]>();
    for (const m of s.marks) {
      const a = byLine.get(m.line);
      if (a) a.push(m);
      else byLine.set(m.line, [m]);
    }
    const long = new Set(s.longLines);
    const gap = new Set(s.gapLines);
    let marksPast = 0;
    const rows = Math.min(s.lines.length, Math.max(1, room.lines));
    room.lines = Math.max(0, room.lines - rows);
    s.lines.slice(0, rows).forEach((text, i) => {
      const n = i + 1;
      const row = el('div', 'rv-line');
      const flag = el('span', 'rv-flag', long.has(n) ? '↔' : gap.has(n) ? '…' : '');
      if (long.has(n)) flag.title = `long line: ${[...text].length} characters`;
      else if (gap.has(n)) flag.title = 'a wide run of spaces in this line';
      const marks = byLine.get(n) ?? [];
      marksPast += Math.max(0, marks.length - room.marks);
      const tx = renderText(el('span', 'rv-tx'), text, marks);
      row.append(el('span', 'rv-no', String(n)), flag, tx);
      box.append(row);
    });
    if (rows < s.lines.length) {
      const row = el('div', 'rv-line rv-rest');
      const tx = el('span', 'rv-tx');
      const parts = s.lines.slice(rows).map((text, i) => {
        const marks = byLine.get(rows + 1 + i) ?? [];
        marksPast += marks.length;
        return linePieces(text, marks, 0)
          .map((p) => ('text' in p ? p.text : MARK_STAND_IN))
          .join('');
      });
      tx.textContent = parts.join('\n');
      row.append(el('span', 'rv-no', `${rows + 1}–${s.lines.length}`), el('span', 'rv-flag'), tx);
      box.append(row);
    }
    return [box, ...renderPast(marksPast, s.lines.length - rows)];
  }

  /** the layers that need consent: one section each, with a box to tick, and all of what it asks for */
  function renderConsents(cs: ConsentEntry[]): HTMLElement[] {
    const has = (what: string) => cs.some((c) => c.parts.some((p) => p.what === what));
    const out: HTMLElement[] = [
      el(
        'p',
        'rv-lead',
        `${source()} has layers that need your approval. ` +
          [
            has('host')
              ? 'Data from another site: loading it sends that site your IP address and the time; nothing has been asked from it.'
              : '',
            has('shader') ? 'A custom shader: it can hide or change what a layer shows; it has not run.' : '',
            has('compute') ? 'More to compute or download than a view starts by itself: it has not started.' : '',
          ]
            .filter(Boolean)
            .join(' ') +
          ' Tick the layers you want. You can go on without them.',
      ),
    ];
    const open = cs.filter((c) => c.decision !== 'approved');
    const boxes = new Map<string, HTMLInputElement>();
    const all = el('input');
    const sync = () => {
      const n = open.filter((c) => ticked.has(c.key)).length;
      all.checked = n === open.length;
      all.indeterminate = n > 0 && n < open.length;
      for (const [key, box] of boxes) box.checked = ticked.has(key);
      syncAllow();
    };
    const tick = (keys: string[], on: boolean) => {
      for (const k of keys) ticked[on ? 'add' : 'delete'](k);
      sync();
    };
    if (open.length > 1) {
      all.type = 'checkbox';
      all.id = 'rv-all';
      all.onchange = () =>
        tick(
          open.map((c) => c.key),
          all.checked,
        );
      const label = el('label');
      label.append(all, `All ${open.length} layers`);
      const row = el('p', 'rv-all');
      row.append(label);
      out.push(row);
    }
    cs.forEach((c, i) => {
      const sec = el('section', 'rv-item');
      sec.dataset.key = c.key;
      sec.dataset.kind = 'consent';
      sec.dataset.decision = c.decision;
      const name = el('span', '', `${cs.length > 1 ? `Layer ${i + 1} of ${cs.length}: ` : 'Layer: '}${displayName(c.layer)}`);
      const state = c.decision === 'approved' ? 'allowed' : c.decision === 'declined' ? 'not allowed' : 'waiting for your review';
      name.append(el('span', 'rv-state', state));
      const h = el('h3');
      if (c.decision === 'approved') h.append(name);
      else {
        const box = el('input', 'rv-tick');
        box.type = 'checkbox';
        box.onchange = () => tick([c.key], box.checked);
        boxes.set(c.key, box);
        const label = el('label');
        label.append(box, name);
        h.append(label);
      }
      sec.append(h);
      for (const p of c.parts) {
        const s = scanCode(p.text);
        if (p.what === 'host') {
          const past = Math.max(0, s.marks.length - room.marks);
          sec.append(
            el('p', 'rv-part rv-host', `Loads data from ${displayName(p.host)}${p.note ? ` (${displayName(p.note)})` : ''}:`),
            renderText(el('p', 'rv-url'), p.text, s.marks),
            ...renderPast(past, 0),
          );
          if (s.marks.length) sec.append(renderWarnings(s, ''));
          if (!p.reached)
            sec.append(
              el(
                'p',
                'rv-part rv-unreached',
                'The security policy of this page does not connect to this site: the layer stays empty even if you allow it.',
              ),
            );
        } else if (p.what === 'shader') {
          sec.append(
            el('p', 'rv-part', `Custom ${p.where}:`),
            sizeOf(s),
            renderWarnings(s, NO_MARKS),
            ...renderCode(s, `Custom ${p.where} of layer ${displayName(c.layer)}, read-only`),
          );
        } else sec.append(el('p', 'rv-part', `Waits to be computed: ${displayName(p.text, 400)}`));
      }
      out.push(sec);
    });
    out.push(
      el(
        'p',
        'rv-ok',
        'Allow adds the ticked layers to the view, until you reload the page or open another view; layers you did not tick are not ' +
          'allowed. Ignore allows none. Layers that are not allowed are left out (or keep the default shader), also in copied links and ' +
          'saved projects. Close decides nothing.',
      ),
    );
    sync();
    return out;
  }

  function renderPanel(es: ReviewEntry[], cs: ConsentEntry[]) {
    room = { lines: DRAW_LIMIT, marks: DRAW_LIMIT };
    const framed = o.framedBy();
    const body = el('div', 'rv-body');
    const h = el('h2', '', cs.length ? 'Review this view' : 'Review Python code');
    h.id = 'rv-title';
    body.append(h);
    const allow = el('button', 'primary');
    allow.id = 'rv-allow';
    syncAllow = () => {
      const n = cs.filter((c) => c.decision !== 'approved' && ticked.has(c.key)).length;
      allow.textContent = n ? `Allow ${plural(n, 'ticked layer')}` : 'Allow ticked layers';
      allow.disabled = !n || framed.length > 0 || heldUntil > 0;
    };
    const lead = el(
      'p',
      '',
      `${source()} carries Python code. Nothing in it has run. Code you approve runs in this page with the page's access: it can ` +
        'read everything the page shows and send it anywhere. Read every line, then approve only code you trust.',
    );
    if (!cs.length) body.append(lead);
    if (framed.length) {
      const f = el('div', 'rv-framed');
      f.setAttribute('role', 'alert');
      f.append(
        `Approval is turned off: this page is shown inside another site (${framed.join(', ')}). A page that frames allineate can ` +
          'cover parts of this panel and make you click without meaning to. Open allineate in a tab of its own to review ' +
          (cs.length ? 'this view: ' : 'and run this code: '),
      );
      const a = el('a', '', 'open in a new tab');
      a.href = doc.location.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      f.append(a, '.');
      body.append(f);
    }
    if (cs.length) {
      body.append(...renderConsents(cs));
      if (es.length) body.append(el('h2', 'rv-python', 'Python code'), lead);
    }
    es.forEach((e, i) => {
      const s = scanOf(e);
      const sec = el('section', 'rv-item');
      sec.dataset.key = e.key;
      sec.dataset.sha256 = e.sha256;
      sec.dataset.kind = e.kind;
      sec.dataset.decision = e.decision;
      const twin = e.kind === 'layers' ? es.findIndex((x, j) => j !== i && x.kind === 'layers' && x.sha256 === e.sha256) : -1;
      const title =
        (e.kind === 'editor'
          ? 'Code for the Python editor'
          : `${plural(e.layers.length, 'layer')}: ${e.layers.map((n) => displayName(n)).join(', ')}`) +
        (twin >= 0 ? ` (the same code as code ${twin + 1}, on other data)` : '');
      sec.append(el('h3', '', es.length > 1 ? `Code ${i + 1} of ${es.length}. ${title}` : title));
      const meta = sizeOf(s);
      const state =
        e.decision === 'approved'
          ? e.kind === 'editor'
            ? 'placed in the editor'
            : 'approved on this data until reload'
          : e.decision === 'declined'
            ? 'not approved'
            : 'waiting for your review';
      meta.append(el('span', 'rv-state', state));
      sec.append(meta);
      if (e.kind === 'layers') sec.append(el('p', 'rv-scope', describeScope(e.scope ?? null)));
      sec.append(renderWarnings(s, NO_MARKS));
      sec.append(...renderCode(s, `${es.length > 1 ? `Code ${i + 1}` : 'Code'}, read-only`));
      if (e.kind === 'editor' && e.decision === 'pending') {
        const put = el('button', 'rv-editor', 'Put in the editor (does not run it)');
        put.disabled = framed.length > 0;
        put.onclick = () => {
          o.toEditor(e.sha256);
          update();
        };
        const drop = el('button', 'rv-discard', 'Discard');
        drop.onclick = () => {
          o.discard(e.sha256);
          update();
        };
        const row = el('p');
        row.append(put, ' ', drop);
        sec.append(row);
      }
      body.append(sec);
    });
    const open = es.filter((e) => e.kind === 'layers' && e.decision !== 'approved');
    const act = el('div', 'rv-actions');
    const n = layerCount(open);
    const run = el('button', 'primary', n ? `${ALLOW_LABEL} (${plural(n, 'layer')})` : ALLOW_LABEL);
    run.id = 'rv-run';
    run.disabled = !n || framed.length > 0;
    if (framed.length) run.title = 'Refused: this page is framed by another site';
    run.onclick = async () => {
      if (o.framedBy().length || Date.now() < heldUntil) return; // checked again at the click
      close();
      await o.run(open.map((e) => e.key));
      refresh();
    };
    allow.onclick = async () => {
      if (o.framedBy().length || Date.now() < heldUntil) return;
      const asked = cs.filter((c) => c.decision !== 'approved').map((c) => c.key);
      const yes = asked.filter((k) => ticked.has(k));
      close();
      await o.consent?.(
        yes,
        asked.filter((k) => !ticked.has(k)),
      );
      refresh();
    };
    const ign = el('button', '', 'Ignore');
    ign.id = 'rv-ignore';
    const pendingAny = [...es, ...cs].some((e) => e.decision === 'pending');
    ign.disabled = !pendingAny;
    ign.onclick = () => {
      const layerKeys = es.filter((e) => e.kind === 'layers' && e.decision === 'pending').map((e) => e.key);
      if (layerKeys.length) o.ignore(layerKeys);
      for (const e of es) if (e.kind === 'editor' && e.decision === 'pending') o.discard(e.sha256);
      const left = cs.filter((c) => c.decision === 'pending').map((c) => c.key);
      if (left.length) void o.consent?.([], left);
      close();
      refresh();
    };
    const cls = el('button', '', 'Close');
    cls.id = 'rv-close';
    cls.onclick = () => close();
    const stale = el('p', 'rv-stale rv-off'); // below the buttons, its room kept: when it appears, nothing moves
    stale.id = 'rv-stale';
    stale.setAttribute('role', 'status');
    if (cs.some((c) => c.decision !== 'approved')) act.append(allow);
    if (es.length || !cs.length) act.append(run);
    act.append(ign, cls, stale);
    if (es.length || !cs.length)
      act.append(
        el(
          'p',
          'rv-note',
          `${ALLOW_LABEL} lets this code (by its SHA-256) run on the data listed with it, or on part of that data, until you reload ` +
            'the page or open another view; nothing is remembered. The same code on other volumes, another level, or a larger box or ' +
            'more planes is asked about again. The data listed is what the layers ask to read: approved code still runs with the ' +
            'page\'s access. Ignore leaves your editor as it is, marks the layers "not approved" and leaves them out of copied links. ' +
            'Close decides nothing.',
        ),
      );
    dialog.replaceChildren(body, act);
    shown = signature(es, cs);
    shownEntries = es;
    shownConsents = cs;
  }

  /** The open panel keeps what it shows; when the entries change it says so, and the person chooses to see the update. */
  function noteChange(es: ReviewEntry[], cs: ConsentEntry[]) {
    const stale = dialog.querySelector<HTMLElement>('#rv-stale');
    if (!stale) return;
    const arrived = arrivedSince(shownEntries, es);
    const n = layerCount(arrived);
    const more = arrivedSince(shownConsents, cs).length;
    const both = more || shownConsents.length;
    const text = both
      ? arrived.length || more
        ? 'More arrived while this panel was open. It is not shown here, and the buttons do not approve it.'
        : 'The view changed while this panel was open. The buttons approve only what is shown here.'
      : arrived.length
        ? `${plural(arrived.length, 'more piece')} of Python code${n ? ` (${plural(n, 'layer')})` : ''} arrived while this panel was open. ` +
          `It is not shown here, and "${ALLOW_LABEL}" does not approve it.`
        : `The view changed while this panel was open. "${ALLOW_LABEL}" approves only the code shown here.`;
    if (!stale.classList.contains('rv-off') && stale.dataset.text === text) return; // unchanged: keep the button under the pointer
    stale.dataset.text = text;
    stale.replaceChildren(text);
    const show = el('button', '', 'Show the update');
    show.id = 'rv-update';
    show.onclick = () => update();
    stale.append(show);
    stale.classList.remove('rv-off');
  }
  /** Show the entries as they are now in the open panel. */
  function update() {
    const [es, cs] = [o.entries(), consents()];
    renderBar(es, cs);
    if (!dialog.open) return;
    renderPanel(es, cs);
    hold();
  }
  /** The allow buttons take no click for RUN_HOLD_MS after the panel shows something new (it opens, or shows an update). */
  function hold() {
    const run = dialog.querySelector<HTMLButtonElement>('#rv-run');
    const held = run && !run.disabled ? run : null;
    const until = (heldUntil = Date.now() + RUN_HOLD_MS);
    if (held) held.disabled = true;
    syncAllow();
    setTimeout(() => {
      if (heldUntil !== until) return; // the panel showed something new meanwhile, with a hold of its own
      heldUntil = 0;
      if (held?.isConnected && !o.framedBy().length) held.disabled = false;
      syncAllow();
    }, RUN_HOLD_MS);
  }

  function refresh() {
    const [es, cs] = [o.entries(), consents()];
    renderBar(es, cs);
    if (dialog.open && signature(es, cs) !== shown) noteChange(es, cs);
  }
  function open() {
    ticked.clear();
    renderPanel(o.entries(), consents());
    if (!dialog.open) dialog.showModal();
    hold();
  }
  function close() {
    if (dialog.open) dialog.close();
  }
  barReview.onclick = () => open();
  barClose.onclick = () => {
    dismissed = signature(...declinedOf(o.entries(), consents()));
    refresh();
  };
  dialog.addEventListener('close', () => refresh());
  return {
    refresh,
    open,
    close,
    bar,
    dialog,
    get isOpen() {
      return dialog.open;
    },
  };
}
