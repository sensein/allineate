// The shapes of an image as they were last saved, while another image is open (#539). This is the one place that knows, for each image, what was
// saved on it and is not on screen: with the shapes themselves (in memory, for the last MAX images), or only which there were (their ids, in
// sessionStorage, which a reload leaves). When the image opens again, its shapes come back, or they count as away (Away of comments.ts), so
// that the page says it, Save asks, and the next reload still knows. An opened project file goes with its shapes.
import { noneAway, readTalk, withoutTalk, type Away, type KeptTalk } from '../../annotate/src/comments.js';

/** the part of trace-ui.js that this uses */
export interface SavedTrace<S> {
  parked(): { asset: string; away: Away; state: S | null } | null;
  takeDraft(state: S, pin: boolean, may?: () => boolean): Promise<boolean>;
  miss(a: Away): void;
}
interface View<S> {
  trace: SavedTrace<S>;
}
/** the part of project-ui.js: the project file whose labels a view shows */
export interface ProjectOf<H, P> {
  shownIn(h: H): P | null;
  follow(h: H, p: P): void;
  /** shows what the open project file has of this image; null: nothing */
  openFor(h: H, asset: string): Promise<boolean> | null;
  /** the open project file: another object for each one */
  idOf(): object | null;
}
interface Kept<S, P> {
  away: Away | null;
  state: S | null;
  project: P | null;
}
type Session = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const KEY = 'hw-saved';
const MAX = 10;
const cleaned = (asset: string, away: unknown): Away | null => readTalk({ asset, of: [], away })?.away ?? null;

/** the comments for a reload, with the label sets of a project file that the view does not show: the reload does not bring them back */
export const talkWithSets = (talk: KeptTalk | null, sets: number): KeptTalk | null =>
  sets ? ({ ...talk, away: { ...talk?.away, sets: sets + (talk?.away?.sets ?? 0) } } as KeptTalk) : talk;

export class SavedShapes<S, P extends { sets: number; id: object }, H extends View<S>> {
  private readonly of = new Map<string, Kept<S, P>>();
  constructor(
    private readonly project: () => ProjectOf<H, P>,
    private readonly tab: Session | null,
  ) {
    try {
      const was = JSON.parse(tab?.getItem(KEY) ?? '{}') as Record<string, unknown>;
      for (const [asset, a] of Object.entries(was)) {
        const away = cleaned(asset, a);
        if (away) this.of.set(asset, { away, state: null, project: null });
      }
    } catch {
      /* no storage, or not readable: only this page knows */
    }
  }
  private note(): void {
    try {
      const all = [...this.of].filter(([, k]) => k.away).map(([asset, k]) => [asset, k.away]);
      if (all.length) this.tab?.setItem(KEY, JSON.stringify(Object.fromEntries(all)));
      else this.tab?.removeItem(KEY);
    } catch {
      /* no room */
    }
  }
  /** the page starts from a kept view: these comments and the outlines with these ids are what was saved on its image, until they are back */
  start(talk: KeptTalk | null, shapes: readonly string[]): void {
    if (!talk?.asset) return;
    const had = withoutTalk(talk)?.away;
    const away = cleaned(talk.asset, { ...had, shapes: [...(had?.shapes ?? []), ...shapes] });
    if (!away) return;
    this.of.set(talk.asset, { away, state: null, project: null });
    this.note();
  }
  /** the view goes */
  park(h: H): void {
    const k = h.trace.parked();
    if (!k) return;
    const project = this.project().shownIn(h);
    const away = { ...k.away, sets: k.away.sets + (project?.sets ?? 0) };
    this.of.delete(k.asset);
    this.of.set(k.asset, { away: noneAway(away) ? null : away, state: k.state, project });
    const full = [...this.of.values()].filter((v) => v.state);
    if (full.length > MAX) full[0]!.state = null;
    this.note();
  }
  /** The image is open again. plain: no link, file or project brought its shapes, and no unsaved work; empty: it shows none. Then its saved shapes
   *  come back ('back'), or they are away ('missing'). `still`: the view is on screen yet; `kept`: keeps the view for a reload, before the copy
   *  here goes. null: there was nothing, or the view went.
   *  An image that the open project file has labels of gets them from there
   *  again: the browser loaded the viewer's page alone again (#568), and its view has the outlines of all shapes. They come back whole, with the
   *  work that was not saved (now). empty: nothing was drawn there since. may: asked once the image has
   *  answered, whether that is still so; else what the person did stays, and these count as away */
  async back(
    h: H,
    asset: string,
    {
      plain,
      empty,
      again,
      still,
      may,
      kept,
      failed,
    }: {
      plain: boolean;
      empty: boolean;
      again?: { now: S | null } | null;
      still: () => boolean;
      may?: () => boolean;
      kept: () => void;
      failed: (e: unknown) => void;
    },
  ): Promise<'back' | 'missing' | null> {
    const k = this.of.get(asset) ?? (again?.now ? { away: null, state: null, project: null } : null);
    const file = this.project();
    let how: 'back' | 'missing' | null = null;
    // the open project file has labels of this image, too, and they were not on screen since it was opened (#565)
    const has = !again && plain && empty && !(k?.state && k.project && k.project.id === file.idOf()) ? file.openFor(h, asset) : null;
    if (has) {
      try {
        if (await has) how = 'back';
      } catch (e) {
        failed(e);
      }
      if (!still()) return null;
    }
    if (!k && !how) return null;
    const state = again?.now ?? k?.state;
    const mine = again ? !!state : plain; // again, without a state: the view brings back what it has, as at the start of the page
    if (!how && mine && empty && state) {
      try {
        const came = await h.trace.takeDraft(state, !!again, may);
        if (!still()) return null;
        if (came && k?.project) file.follow(h, k.project);
        if (came) how = 'back';
      } catch (e) {
        failed(e);
      }
    }
    if (!still()) return null;
    if (mine && !how && k?.away) {
      h.trace.miss(k.away);
      how = 'missing';
    }
    if (how) kept();
    this.of.delete(asset);
    this.note();
    return how;
  }
}
