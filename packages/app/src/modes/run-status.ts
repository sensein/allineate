// What a run is doing now, for a model and for Python (issue #450): the time so far, the step in words, and a bar when it is known how much is
// left. No part is made up: a step that cannot say it has a bar that only moves.
import { shownText } from '../../../annotate/src/project.js';
import { h } from './dom.js';

export type StepName = 'start' | 'python' | 'model' | 'read' | 'tile' | 'compute' | 'code' | 'outline' | 'align';
export interface RunStep {
  step?: StepName;
  done?: number;
  total?: number;
  /** what the code says about itself (ng.progress) */
  text?: string;
}
const WORDS: Record<StepName, string> = {
  start: 'Running …',
  python: 'Loading Python …',
  model: 'Loading the model …',
  read: 'Reading the image …',
  tile: 'Computing …',
  compute: 'Computing …',
  code: 'Computing …',
  outline: 'Making outlines …',
  align: 'Aligning …',
};
/** 0 to 1, or null when it is not known */
export const partDone = (p: RunStep): number | null =>
  Number.isFinite(p.total) && p.total! > 0 && Number.isFinite(p.done) ? Math.min(1, Math.max(0, p.done! / p.total!)) : null;
export function stepText(p: RunStep): string {
  const known = partDone(p) !== null;
  if (known && p.step === 'read') return `Reading the image: ${p.done} of ${p.total} files`;
  if (known && p.step === 'tile') return `Part ${Math.min(p.done! + 1, p.total!)} of ${p.total}`;
  if (p.step === 'code') {
    const said = shownText(p.text ?? '', 80).trim();
    return `${said || 'Computing'}: ${Math.round(100 * (partDone(p) ?? 0))} %`;
  }
  return WORDS[p.step ?? 'start'];
}
export function timeText(seconds: number): string {
  const s = Math.floor(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
export const doneText = (seconds: number): string =>
  seconds < 1 ? 'Done in under a second.' : `Done in ${timeText(Math.round(seconds))}.`;

export interface RunStatus {
  box: HTMLElement;
  /** a run begins. note: what holds while it goes on */
  start(note: string, canStop: boolean): void;
  set(p: RunStep): void;
  /** gives the seconds that it took */
  end(): number;
}
export function runStatus(onStop: () => void): RunStatus {
  const bar = h('progress', { id: 'hw-run-bar', 'aria-label': 'Progress' });
  const step = h('span', { id: 'hw-run-step', role: 'status' });
  const time = h('span', { id: 'hw-run-time', className: 'note' });
  const stop = h('button', { type: 'button', id: 'hw-run-stop', onclick: onStop }, 'Stop');
  const note = h('p', { className: 'note' });
  const box = h('div', { id: 'hw-run-progress', hidden: true }, bar, h('div', { className: 'hw-run-row' }, step, time, stop), note);
  let began = 0;
  let timer: ReturnType<typeof setInterval> | undefined;
  const seconds = () => (performance.now() - began) / 1000;
  const tick = () => (time.textContent = timeText(seconds()));
  function set(p: RunStep) {
    const part = partDone(p);
    if (part === null) bar.removeAttribute('value');
    else bar.value = part;
    const text = stepText(p);
    if (step.textContent !== text) step.textContent = text;
    tick();
  }
  return {
    box,
    start(text, canStop) {
      began = performance.now();
      note.textContent = text;
      stop.hidden = !canStop;
      box.hidden = false;
      set({ step: 'start' });
      clearInterval(timer);
      timer = setInterval(tick, 500);
    },
    set,
    end() {
      clearInterval(timer);
      box.hidden = true;
      return seconds();
    },
  };
}
