// Small DOM helpers for the modes UI. Elements are built with createElement and textContent only: no HTML strings.

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** h('button', { className: 'x', title: 't', onclick: fn, dataset: { mode: 'a' } }, 'text', child) */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null) continue;
    if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'className' || k === 'textContent' || k === 'title' || k === 'id' || k === 'htmlFor' || k in el)
      (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of kids) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null => document.getElementById(id) as T | null;

/**
 * The nodes that make up an existing control: a checkbox inside its `label.check` moves with the label; a control with a
 * separate `<label for=id>` moves with it.
 */
export function controlNodes(id: string): HTMLElement[] {
  const el = byId(id);
  if (!el) return [];
  const wrap = el.parentElement;
  if (wrap && wrap.tagName === 'LABEL' && wrap.classList.contains('check')) return [wrap];
  const lab = document.querySelector<HTMLElement>(`label[for="${id}"]`);
  return lab ? [lab, el] : [el];
}

/** Move existing controls (by id, with their labels) to the end of `into`. Their event handlers and values move with them. */
export function adopt(into: HTMLElement, ids: readonly string[]): void {
  for (const id of ids) for (const n of controlNodes(id)) into.append(n);
}

/**
 * Set a select / input the shell owns and let the shell react as if the person had changed it. A list without that value keeps what it
 * has: set to a value that it does not offer it would be empty, and the shell would go on with no value at all.
 */
export function setControl(id: string, value: string | boolean): void {
  const el = byId<HTMLInputElement | HTMLSelectElement>(id);
  if (!el) return;
  if (typeof value === 'boolean' && el instanceof HTMLInputElement) {
    if (el.checked === value) return;
    el.checked = value;
  } else {
    if (el.value === String(value)) return;
    if (el instanceof HTMLSelectElement && ![...el.options].some((o) => o.value === value)) return;
    el.value = String(value);
  }
  el.dispatchEvent(new Event('change'));
}

/** A labeled section; `open` false makes it fold away. */
export function section(title: string, open = true, ...kids: Child[]): HTMLDetailsElement {
  const d = h('details', { className: 'hw-sec', open }, h('summary', {}, title), ...kids);
  return d;
}

export function download(name: string, text: string, type: string): void {
  const a = h('a', { download: name });
  a.href = URL.createObjectURL(new Blob([text], { type }));
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000); // a slow browser may start reading the blob late
}

export const isTyping = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable === true;
};

/** a field that a person types text into: it has an undo of its own (a checkbox, a color or a list has none) */
export const isTextField = (t: EventTarget | null): boolean => {
  const el = t as HTMLInputElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  if (el.tagName === 'INPUT') return !/^(checkbox|radio|range|color|button|submit|reset|file|image)$/.test(el.type);
  return el.tagName === 'TEXTAREA' || el.isContentEditable === true;
};
