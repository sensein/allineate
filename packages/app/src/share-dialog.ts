// A small in-page dialog that says what something carries and asks how to go on (issue #76): "Copy link" when the link would
// carry Python code, "Export labels" before a label file is written. Built with createElement and textContent only, into
// packages/app/site/share.js with the pure logic of share.ts (re-exported here).
export * from './share.js';
export { copyInClick } from './clipboard.js';
export { draftTime } from './draft-time.js';
export { Drafts, forgetDeleted } from './drafts.js';
export { withoutTalk } from '../../annotate/src/comments.js';
export { SavedShapes, talkWithSets } from './saved-shapes.js';
export { drawnAsSaved, keepLost, keepStart, keptHash, notesAsSaved, otherAddress, withMode } from './again.js';

export interface ChoiceOptions {
  doc: Document;
  /** id of the <dialog> element (one per kind of question; reused) */
  id: string;
  title: string;
  /** sentence before the list */
  intro: string;
  /** what it carries, one line each */
  lines: string[];
  /** a text to copy by hand: it has the focus and is selected when the dialog opens */
  field?: { label: string; value: string };
  /** more lists after the first, each with its own sentence (element id `<id>-<section id>`) */
  sections?: { id: string; intro: string; lines: string[] }[];
  /** optional checkboxes, read when a button is clicked */
  checks?: { id: string; label: string; checked: boolean }[];
  /** buttons, in order; the dialog closes on any of them */
  buttons: { id: string; label: string; primary?: boolean }[];
  /** id of the button that has the focus when the dialog opens (Enter clicks it); default: the first button */
  focus?: string;
  /** small print under the buttons */
  note?: string;
}

export interface Choice {
  /** id of the button clicked, or null when the dialog was closed otherwise (Escape) */
  button: string | null;
  checks: Record<string, boolean>;
}

const STYLE = `
dialog.sh-dialog { width:min(720px,94vw); max-height:90vh; padding:0; border:1px solid var(--line,#d9d9d3); border-radius:10px;
  background:var(--panel,#fff); color:var(--ink,#1c1c1a); font:14px/1.45 system-ui,sans-serif; }
dialog.sh-dialog::backdrop { background:rgba(0,0,0,.4); }
dialog.sh-dialog .sh-body { padding:14px 18px; overflow:auto; max-height:calc(90vh - 110px); }
dialog.sh-dialog h2 { margin:0 0 6px; font-size:16px; } dialog.sh-dialog ul { margin:6px 0; padding-left:20px; }
dialog.sh-dialog li { word-break:break-word; }
dialog.sh-dialog label { display:flex; gap:6px; align-items:flex-start; margin:10px 0 0; color:var(--ink,#1c1c1a); font-size:13px; }
dialog.sh-dialog label input { width:auto; margin-top:3px; }
dialog.sh-dialog .sh-field { width:100%; box-sizing:border-box; padding:7px 8px; font:13px ui-monospace,monospace; }
dialog.sh-dialog .sh-actions { display:flex; flex-wrap:wrap; gap:8px; padding:10px 18px; border-top:1px solid var(--line,#d9d9d3); }
dialog.sh-dialog .sh-actions button { width:auto; margin:0; padding:5px 12px; }
dialog.sh-dialog .sh-note { flex-basis:100%; margin:0; color:var(--muted,#6b6b66); font-size:12px; }
`;

/** the pending question of each dialog, so a new one first cancels it */
const pending = new WeakMap<HTMLDialogElement, (button: string | null) => void>();

/** Show the dialog and wait for the person's choice. */
export function askChoice(o: ChoiceOptions): Promise<Choice> {
  const { doc } = o;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] => {
    const e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  if (!doc.getElementById('sh-style')) {
    const st = el('style');
    st.id = 'sh-style';
    st.textContent = STYLE;
    doc.head.append(st);
  }
  let dlg = doc.getElementById(o.id) as HTMLDialogElement | null;
  if (!dlg) {
    dlg = el('dialog', 'sh-dialog');
    dlg.id = o.id;
    doc.body.append(dlg);
  }
  pending.get(dlg)?.(null);
  const d = dlg;
  const body = el('div', 'sh-body');
  const h = el('h2', '', o.title);
  h.id = `${o.id}-title`;
  d.setAttribute('aria-labelledby', h.id);
  const ul = el('ul');
  for (const line of o.lines) ul.append(el('li', '', line));
  body.append(h, el('p', '', o.intro), ul);
  const field = o.field && el('input', 'sh-field');
  if (o.field && field) {
    field.id = `${o.id}-field`;
    field.readOnly = true;
    field.value = o.field.value;
    field.setAttribute('aria-label', o.field.label);
    body.append(field);
  }
  for (const sec of o.sections ?? []) {
    const div = el('div', 'sh-section');
    div.id = `${o.id}-${sec.id}`;
    const list = el('ul');
    for (const line of sec.lines) list.append(el('li', '', line));
    div.append(el('p', '', sec.intro));
    if (sec.lines.length) div.append(list);
    body.append(div);
  }
  const boxes = new Map<string, HTMLInputElement>();
  for (const c of o.checks ?? []) {
    const lab = el('label');
    const box = el('input');
    box.type = 'checkbox';
    box.id = `${o.id}-${c.id}`;
    box.checked = c.checked;
    boxes.set(c.id, box);
    lab.append(box, c.label);
    body.append(lab);
  }
  const act = el('div', 'sh-actions');
  return new Promise<Choice>((resolve) => {
    let done = false;
    // The browser reports a closed dialog with its next frame, which can be a second later on a busy computer. The question
    // that was answered before must not close this one then (#414).
    const onClose = () => {
      if (!d.open) finish(null);
    };
    const onCancel = (e: Event) => {
      e.preventDefault(); // Escape is an answer, too: it counts now
      finish(null);
    };
    const finish = (button: string | null) => {
      if (done) return;
      done = true;
      d.removeEventListener('cancel', onCancel);
      d.removeEventListener('close', onClose);
      pending.delete(d);
      const checks: Record<string, boolean> = {};
      for (const [k, b] of boxes) checks[k] = b.checked;
      if (d.open) d.close();
      resolve({ button, checks });
    };
    pending.set(d, finish);
    let first: HTMLButtonElement | null = null;
    for (const b of o.buttons) {
      const btn = el('button', b.primary ? 'primary' : '', b.label);
      btn.id = `${o.id}-${b.id}`;
      btn.onclick = () => finish(b.id);
      if (b.id === (o.focus ?? o.buttons[0]?.id)) first = btn;
      act.append(btn);
    }
    if (o.note) act.append(el('p', 'sh-note', o.note));
    if (first && !field) first.autofocus = true;
    d.replaceChildren(body, act);
    d.addEventListener('close', onClose);
    d.addEventListener('cancel', onCancel);
    d.showModal();
    if (field) field.select();
    else first?.focus(); // not a checkbox or the first button by document order: the button asked for
  });
}
