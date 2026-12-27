// The shapes of an image as they were last saved, while another image is open (#539). This is the one place that knows, for each image, what was
// saved on it and is not on screen: with the shapes themselves (in memory, for the last MAX images), or only which there were (their ids, in
// sessionStorage, which a reload leaves). When the image opens again, its shapes come back, or they count as away (Away of comments.ts), so
// that the page says it, Save asks, and the next reload still knows. An opened project file goes with its shapes.
import { bothAway, noneAway, readTalk, withoutTalk, type Away, type KeptTalk } from '../../annotate/src/comments.js';

/** the part of trace-ui.js that this uses */
export interface SavedTrace<S> {
  parked(): { asset: string; away: Away; state: S | null } | null;
  takeDraft(state: S, pin: boolean): Promise<void>;
  miss(a: Away): void;
}
interface View<S> {
  trace: SavedTrace<S>;
}
/** the part of project-ui.js: the project file whose labels a view shows */
export interface ProjectOf<H, P> {
  shownIn(h: H): P | null;
  follow(h: H, p: P): void;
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

export class SavedShapes<S, P extends { docs: readonly unknown[] }, H extends View<S>> {
  private readonly of = new Map<string, Kept<S, P>>();
  /** what is saved on the image on screen, when its view has no room for a reload (#366) */
  private noRoom: { asset: string; away: Away } | null = null;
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
      const all = new Map([...this.of].flatMap(([asset, k]) => (k.away ? [[asset, k.away] as const] : [])));
      if (this.noRoom) all.set(this.noRoom.asset, bothAway(all.get(this.noRoom.asset) ?? null, this.noRoom.away)!);
      if (all.size) this.tab?.setItem(KEY, JSON.stringify(Object.fromEntries(all)));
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
  private shown(h: H) {
    const k = h.trace.parked();
    if (!k) return null;
    const project = this.project().shownIn(h);
    return { ...k, project, away: { ...k.away, sets: k.away.sets + (project ? project.docs.length - 1 : 0) } };
  }
  /** The view on screen was kept for a reload (null), or it has no room (`h`): then the next page finds what was saved on it, as away. Nothing
   *  changes for this page, which still has the shapes */
  keep(h: H | null): void {
    const k = h && this.shown(h);
    const had = this.noRoom;
    this.noRoom = k && !noneAway(k.away) ? { asset: k.asset, away: k.away } : null;
    if (had || this.noRoom) this.note();
  }
  /** the view goes */
  park(h: H): void {
    this.noRoom = null;
    const k = this.shown(h);
    if (!k) return;
    const { away, project } = k;
    this.of.delete(k.asset);
    this.of.set(k.asset, { away: noneAway(away) ? null : away, state: k.state, project });
    const full = [...this.of.values()].filter((v) => v.state);
    if (full.length > MAX) full[0]!.state = null;
    this.note();
  }
  /** The image is open again. plain: no link, file or project brought its shapes, and no unsaved work; empty: it shows none. Then its saved shapes
   *  come back ('back'), or they are away ('missing'). `still`: the view is on screen yet; `kept`: keeps the view for a reload, before the copy
   *  here goes. null: there was nothing, or the view went */
  async back(
    h: H,
    asset: string,
    {
      plain,
      empty,
      still,
      kept,
      failed,
    }: { plain: boolean; empty: boolean; still: () => boolean; kept: () => void; failed: (e: unknown) => void },
  ): Promise<'back' | 'missing' | null> {
    const k = this.of.get(asset);
    if (!k) return null;
    let how: 'back' | 'missing' | null = null;
    if (plain && empty && k.state) {
      try {
        await h.trace.takeDraft(k.state, false);
        if (!still()) return null;
        if (k.project) this.project().follow(h, k.project);
        how = 'back';
      } catch (e) {
        failed(e);
      }
    }
    if (!still()) return null;
    if (plain && !how && k.away) {
      h.trace.miss(k.away);
      how = 'missing';
    }
    if (how) kept();
    this.of.delete(asset);
    this.note();
    return how;
  }
}
