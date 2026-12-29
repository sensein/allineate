// What people say about the selected shape (issue #462), under its box in the right panel of Annotate: threads with one level of replies.
// What a comment is stays in packages/annotate/src/comments.ts, and the records in packages/app/site/trace-ui.js; this file shows them and passes on what
// the person does. Names and texts can come from files: they are set as text only, and signs that hide or turn text around are shown as "?".
import {
  COMMENT_LIMITS,
  NO_NAME,
  standingIn,
  threadsOf,
  type Comment,
  type CommentAct,
  type Rec,
  type Thread,
} from '../../../annotate/src/comments.js';
import { icon } from './annotate-bars.js';
import { h } from './dom.js';

// the two joiners stay: words of several languages, and emoji, are written with them, and they turn nothing around
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;
/** a text or a name from a file: line breaks and tabs stay, other signs that cannot be seen become "?" */
export const plainText = (s: string): string => s.replace(HIDDEN, (c) => (/[\n\t\u200c\u200d]/.test(c) ? c : '?'));
const oneLine = (s: string): string => plainText(s).replace(/\s+/g, ' ');

/** Dec 24, 09:12, in the time of this computer; with the year when it is another one */
export function timeText(at: string, now: Date = new Date()): string {
  const d = new Date(at);
  const year = d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' as const };
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', ...year, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
/** the name of a writer as shown. "You" and "No name" are words of this page: a person who typed one of them is shown in quotes */
export function writerText(by: string, own = false): string {
  if (own) return 'You';
  if (by === NO_NAME) return 'No name';
  const name = oneLine(by).trim();
  return /^(you|no name)$/i.test(name) ? `\u201c${name}\u201d (name)` : name;
}
/** the open threads first, each part in the order of time */
export const inPlace = (list: readonly Thread[]): Thread[] => [...list.filter((t) => !t.resolved), ...list.filter((t) => t.resolved)];

export interface CommentsDeps {
  records(shape: string): readonly Rec[];
  /** it was written in this tab */
  wrote(id: string): boolean;
  /** the person's name, or "anonymous" */
  me(): string;
  act(shape: string, a: CommentAct): Promise<unknown>;
  /** the person writes, or stopped */
  writing(on: boolean): void;
  close(): void;
  /** the shape is still in the view */
  there(shape: string): boolean;
  /** say it on the image */
  tell(text: string): void;
}
/** said at "Delete" */
const COPIES =
  'Copies that others have show the text until they take in your update. ' +
  'Names are not checked: somebody who uses your name can delete your text there, too.';
export interface CommentsPanel {
  box: HTMLElement;
  /** show the comments of this shape; null: none is selected */
  show(shape: string | null): void;
  /** texts that were begun and not sent */
  drafts(): number;
  dispose(): void;
}

interface Field {
  shape: string;
  el: HTMLElement;
  text: HTMLTextAreaElement;
  /** what the button does changed: the name, or whether there is a text */
  update(): void;
  close(): void;
}
/** what is open in the comments of one shape */
interface State {
  reply: string | null;
  edit: string | null;
  menu: string | null;
  unfolded: Set<string>;
}

/** `about`: the box of the shape, which the tab "Shape" shows on a small screen */
export function commentsPanel(d: CommentsDeps, about: HTMLElement): CommentsPanel {
  let shape: string | null = null;
  let sig = '';
  const states = new Map<string, State>();
  const fields = new Map<string, Field>(); // by shape and place: what is typed stays while the person looks at another shape
  const stateOf = (id: string): State => {
    let s = states.get(id);
    if (!s) states.set(id, (s = { reply: null, edit: null, menu: null, unfolded: new Set() }));
    return s;
  };

  const tab = (key: string, text: string) =>
    h('button', { type: 'button', role: 'tab', id: `hw-tab-${key}`, dataset: { tab: key }, onclick: () => setTab(key) }, text);
  const tabs = [tab('shape', 'Shape'), tab('talk', 'Comments')];
  const shut = h(
    'button',
    { type: 'button', id: 'hw-talk-close', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => d.close() },
    '✕',
  );
  const head = h('h3', { id: 'hw-talk-head' });
  const threads = h('div', { id: 'hw-threads' });
  const fresh = h('div', { id: 'hw-comment-new' });
  const talk = h('section', { id: 'hw-talk', 'aria-label': 'Comments on the selected shape' }, head, threads, fresh);
  const bar = h('div', { id: 'hw-tabs' }, h('div', { role: 'tablist', 'aria-label': 'The selected shape' }, ...tabs), shut);
  const box = h('div', { id: 'hw-one', hidden: true }, bar, about, talk);
  function setTab(key: string) {
    box.dataset.tab = key;
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.tab === key));
  }
  setTab('shape');

  const writes = () => {
    const at = document.activeElement;
    return at instanceof HTMLTextAreaElement && talk.contains(at);
  };
  talk.addEventListener('focusin', () => writes() && d.writing(true));
  // not at once: a press on Send takes the keyboard from the text first, and the button must not move away under the finger
  talk.addEventListener('focusout', () => setTimeout(() => d.writing(writes()), 250));

  function field(key: string, o: { hint: string; button: string; start?: string; send(text: string): CommentAct; done(): void }): Field {
    const old = fields.get(key);
    if (old) return old;
    const id = shape!;
    let busy = false;
    const text = h('textarea', { rows: 1, maxLength: COMMENT_LIMITS.text, placeholder: o.hint, 'aria-label': o.hint });
    text.defaultValue = o.start ?? '';
    text.dir = 'auto';
    const who = h('span', { className: 'note' });
    const send = h('button', { type: 'button', className: 'primary', dataset: { talk: 'send' }, onclick: () => void go() }, o.button);
    const wrong = h('p', { role: 'alert', className: 'hw-warn', hidden: true });
    const stop = h('button', { type: 'button', dataset: { talk: 'cancel' }, onclick: () => f.close() }, 'Cancel');
    const el = h('div', { className: 'hw-write' }, text, wrong, h('div', { className: 'hw-line' }, who, stop, send));
    const update = () => {
      const me = d.me();
      who.textContent = me === NO_NAME ? 'no name given' : `as ${oneLine(me)}`;
      who.title =
        me === NO_NAME ? 'You can type your name under Save. It is asked for when you save' : 'The name typed under Save. Nobody checks it';
      send.disabled = busy || !text.value.trim() || text.value === o.start;
    };
    const leave = () => {
      fields.delete(key);
      el.classList.remove('on');
      if (el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
      o.done();
    };
    async function go() {
      if (busy || !text.value.trim() || text.value === o.start) return;
      busy = true;
      wrong.hidden = true;
      update();
      try {
        await d.act(id, o.send(text.value));
        leave();
      } catch (e) {
        wrong.textContent = e instanceof Error ? e.message : String(e);
        wrong.hidden = false;
      } finally {
        busy = false;
        update();
      }
    }
    text.addEventListener('focus', () => {
      el.classList.add('on');
      update();
    });
    text.addEventListener('input', update);
    text.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void go();
      } else if (e.key === 'Escape') {
        // it closes, and a text that was begun is there again when the person comes back
        e.stopPropagation();
        if (!text.value.trim() || text.value === o.start) f.close();
        else {
          text.blur();
          if (key !== `${id} new`) o.done();
        }
      } else return;
      e.stopPropagation();
    });
    const f: Field = { shape: id, el, text, update, close: leave };
    fields.set(key, f);
    update();
    return f;
  }

  const button = (text: string, act: string, onclick: () => void, more: Record<string, unknown> = {}) =>
    h('button', { type: 'button', dataset: { talk: act }, onclick, ...more }, text);

  function render(force = false) {
    if (shape === null) return;
    const id = shape;
    const s = stateOf(id);
    const list = d.records(id);
    const me = d.me();
    const all = inPlace(threadsOf(list));
    const there = new Set(all.flatMap((t) => [t.head.id, ...t.replies.map((c) => c.id)]));
    const heads = new Set(all.filter((t) => !t.resolved && standingIn(t).length).map((t) => t.head.id));
    if (s.reply && !heads.has(s.reply)) s.reply = null;
    if (s.edit && !there.has(s.edit)) s.edit = null;
    if (s.menu && !there.has(s.menu)) s.menu = null;
    const now = JSON.stringify([id, me, all, s.reply, s.edit, s.menu, [...s.unfolded], [...there].filter(d.wrote)]);
    if (!force && now === sig) return;
    sig = now;
    const n = all.reduce((k, t) => k + standingIn(t).length, 0);
    head.textContent = tabs[1]!.textContent = n ? `Comments ${n}` : 'Comments';

    const again = (change: () => void, focus?: () => HTMLElement | null | undefined) => () => {
      change();
      render(true);
      focus?.()?.focus();
    };
    const run = (a: CommentAct, focus?: string) => () => {
      s.menu = null;
      const done = () => {
        render(true);
        if (focus && shape === id)
          threadEl(focus)?.querySelector<HTMLElement>('[data-talk="reply"], [data-talk="fold"], [data-talk="again"]')?.focus();
      };
      d.act(id, a).then(done, (e: unknown) => {
        done();
        d.tell(e instanceof Error ? e.message : String(e));
      });
    };
    const threadEl = (of: string) => [...threads.children].find((x) => (x as HTMLElement).dataset.thread === of);
    const mine = (c: Comment) => d.wrote(c.id) || (me !== NO_NAME && c.by === me);
    const nameOf = (x: { by: string }, own = false) => writerText(x.by, own);

    /** Comment deleted by Ana, Dec 24, 09:12 */
    const goneText = (c: Comment) => {
      if (!c.gone) return 'Comment deleted';
      const you = c.gone.by === me && (me !== NO_NAME || d.wrote(c.gone.id));
      const who = you ? ' by you' : c.gone.by === NO_NAME ? '' : ` by ${nameOf(c.gone)}`;
      return `Comment deleted${who}, ${timeText(c.gone.at)}`;
    };
    const editing = (c: Comment) => {
      const f = field(`${id} edit ${c.id}`, {
        hint: 'Edit the comment',
        button: 'Save',
        start: c.text!,
        send: (text) => ({ op: 'edit', of: c.id, text }),
        done: again(() => (s.edit = null)),
      });
      return f.el;
    };
    const one = (c: Comment, t: Thread) => {
      const re = c !== t.head;
      // what a file replaced or deleted stays in sight, until the person removes it
      const before =
        c.was &&
        h(
          'details',
          { className: 'hw-was' },
          h('summary', {}, c.was.length === 1 ? 'Earlier text' : `${c.was.length} earlier texts`),
          ...c.was.map((w) => {
            const p = h('p', {}, plainText(w.text));
            p.dir = 'auto';
            return h('div', {}, h('span', { className: 'note' }, h('bdi', {}, nameOf(w)), `, ${timeText(w.at)}`), p);
          }),
          button('Remove', 'forget', run({ op: 'forget', of: c.id }, t.head.id)),
        );
      if (c.text === null)
        return h('div', { className: `hw-said gone${re ? ' re' : ''}`, dataset: { comment: c.id } }, goneText(c), before);
      const own = mine(c);
      const time = h('time', { dateTime: c.at, title: new Date(c.at).toLocaleString('en-US') }, timeText(c.at));
      const edited =
        c.edited &&
        h(
          'span',
          { className: 'note', title: `${nameOf(c.edited)}, ${timeText(c.edited.at)}` },
          c.edited.by === c.by ? 'edited' : `edited by ${nameOf(c.edited)}`,
        );
      const dots =
        own &&
        s.edit !== c.id &&
        button(
          '•••',
          'menu',
          again(
            () => (s.menu = s.menu === c.id ? null : c.id),
            () => threads.querySelector<HTMLElement>(`[data-of="${c.id}"]`),
          ),
          {
            'aria-expanded': String(s.menu === c.id),
            'aria-label': 'Edit or delete this comment',
          },
        );
      if (dots) dots.dataset.of = c.id;
      const text = h('p', {}, plainText(c.text));
      text.dir = 'auto';
      return h(
        'div',
        { className: `hw-said${re ? ' re' : ''}`, dataset: { comment: c.id } },
        h(
          'div',
          { className: 'hw-line' },
          h('b', { title: own ? '' : 'As typed. Nobody checks it' }, h('bdi', {}, nameOf(c, d.wrote(c.id) && c.by === me))),
          time,
          edited,
          dots,
        ),
        s.edit === c.id ? editing(c) : text,
        before,
        s.menu === c.id &&
          s.edit !== c.id &&
          h(
            'div',
            { className: 'hw-line' },
            button(
              'Edit',
              'edit',
              again(
                () => Object.assign(s, { edit: c.id, reply: null, menu: null }),
                () => fields.get(`${id} edit ${c.id}`)?.text,
              ),
            ),
            button('Delete', 'delete', run({ op: 'delete', of: c.id }, t.head.id)),
          ),
        s.menu === c.id && s.edit !== c.id && h('p', { className: 'hw-copies' }, COPIES),
      );
    };
    const thread = (t: Thread) => {
      const of = t.head.id;
      const open = !t.resolved || s.unfolded.has(of);
      const line = t.resolved
        ? open
          ? `Resolved by ${t.resolved.by === me && me !== NO_NAME ? 'you' : nameOf(t.resolved)}`
          : `Resolved: ${oneLine(standingIn(t)[0]?.text ?? goneText(t.head))}`
        : '';
      const fold =
        t.resolved &&
        h(
          'button',
          {
            type: 'button',
            className: 'hw-fold',
            dataset: { talk: 'fold' },
            'aria-expanded': String(open),
            onclick: again(
              () => (open ? s.unfolded.delete(of) : s.unfolded.add(of)),
              () => threadEl(of)?.querySelector<HTMLElement>('[data-talk="fold"]'),
            ),
          },
          icon('ok'),
          h('span', {}, line),
        );
      const el = h('div', { className: 'hw-thread', dataset: { thread: of } }, fold);
      if (!open) return el;
      el.append(one(t.head, t), ...t.replies.map((c) => one(c, t)));
      if (s.reply === of)
        el.append(
          field(`${id} reply ${of}`, {
            hint: 'Write a reply',
            button: 'Reply',
            send: (text) => ({ op: 'add', to: of, text }),
            done: again(
              () => (s.reply = null),
              () => threadEl(of)?.querySelector<HTMLElement>('[data-talk="reply"]'),
            ),
          }).el,
        );
      else if (standingIn(t).length)
        el.append(
          h(
            'div',
            { className: 'hw-line' },
            ...(t.resolved
              ? [button('Open again', 'again', run({ op: 'open', of }, of))]
              : [
                  button(
                    'Reply',
                    'reply',
                    again(
                      () => Object.assign(s, { reply: of, edit: null, menu: null }),
                      () => fields.get(`${id} reply ${of}`)?.text,
                    ),
                  ),
                  button('Resolve', 'resolve', () => {
                    s.unfolded.delete(of);
                    run({ op: 'resolve', of }, of)();
                  }),
                ]),
          ),
        );
      return el;
    };

    // the field that has the keyboard keeps it, and its caret
    const at = document.activeElement;
    const held = at instanceof HTMLTextAreaElement && threads.contains(at) ? { at, from: at.selectionStart, to: at.selectionEnd } : null;
    const top = threads.scrollTop;
    threads.replaceChildren(...all.map(thread));
    threads.hidden = !all.length;
    threads.scrollTop = top;
    if (held && threads.contains(held.at)) {
      held.at.focus({ preventScroll: true });
      held.at.setSelectionRange(held.from, held.to);
    }
    const f = field(`${id} new`, {
      hint: all.length ? 'Write another comment' : 'Write a comment',
      button: 'Comment',
      send: (text) => ({ op: 'add', text }),
      done: () => {
        render(true);
        // the new one is the last of the open threads: the keyboard goes there, and it is in sight
        [...threads.querySelectorAll<HTMLElement>('[data-talk="reply"]')].pop()?.focus();
      },
    });
    f.text.placeholder = all.length ? 'Write another comment' : 'Write a comment';
    f.update();
    if (fresh.firstChild !== f.el) fresh.replaceChildren(f.el);
    fresh.hidden = !!(s.reply || s.edit);
  }

  return {
    box,
    show(id) {
      if (id !== shape) {
        shape = id;
        sig = '';
        fresh.replaceChildren();
        threads.replaceChildren();
        // on a small screen a shape that people talk about opens with the comments, any other one with its name and label
        if (id !== null) setTab(d.records(id).length ? 'talk' : 'shape');
      }
      box.hidden = id === null;
      if (id === null) d.writing(false);
      render();
    },
    drafts: () =>
      [...fields.values()].filter((f) => d.there(f.shape) && f.text.value.trim() && f.text.value !== f.text.defaultValue).length,
    dispose() {
      fields.clear();
      states.clear();
    },
  };
}
