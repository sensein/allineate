// Types for the page glue packages/app/site/project-ui.js (issue #22), so tests can drive its real load and save handlers.
export interface ProjectUiHook {
  ready: boolean;
  viewState: () => unknown;
  trace: {
    readonly rev: number;
    info: () => { grid: unknown; edits: number; doc: string };
    clear: () => void;
    loadJson: (text: string) => Promise<{ blocks: number; outlines: number }>;
    /** "Load labels": the size is checked before the file is read */
    loadFile: (f: File) => Promise<{ blocks: number; outlines: number }>;
    unsaved: () => unknown;
    isOf: (asset: string | null, used?: boolean) => Promise<boolean>;
    exportJson: (o?: { anonymous?: boolean }) => Promise<string>;
    exportAll: (o?: { anonymous?: boolean; names?: boolean }) => Promise<{ asset: string | null; role: string | null; text: string }[]>;
  };
}
export function installProject(opts: {
  $: (id: string) => unknown;
  hook: () => ProjectUiHook | null;
  uiState: () => Record<string, unknown>;
  restore: (saved: { ui: Record<string, unknown>; ng: unknown }, source?: string) => Promise<void>;
  /** asks about what the last file has and this page does not since a reload; false: do not save */
  askAway?: (also?: string) => Promise<boolean>;
  /** call it before a file is made; what it gives back is called once the file is out */
  savePoint?: (h: ProjectUiHook) => () => void;
  /** says that names typed for the shapes of these label documents go into the file; false: do not save */
  sayNames?: (texts: string[]) => Promise<boolean>;
  /** what went wrong, for the image; '': no longer. `close`: the person has read it */
  failed?: (text: string, close: () => void) => void;
  banner: { log: (msg: string, level?: string) => void };
  assets: { zarr: string }[];
  /** code for the Python editor from the file: waits in the review panel (shell.js, issue #67) */
  offerEditorCode: (code: string, source: string) => void;
  /** the modes UI (window.__modes), or null without it */
  modes?: () => { readonly mode: string; setMode: (m: string) => void } | null;
  /** pairs are marked to align two images, and "Done" is not pressed yet */
  marking?: () => boolean;
  /** says something on the image for a few seconds (`ms`) */
  tell?: (text: string, ms?: number) => void;
  /** what a person calls the image with these labels; null: not known here */
  imageName?: (asset: string | null) => string | null;
}): ProjectUi;
/** what installProject gives back, also window.__project */
export interface ProjectUi {
  save: () => Promise<void>;
  load: (f: File) => Promise<void>;
  /** "Load labels" (#357): what is wrong is said as for a project file */
  loadLabels: (f: File) => Promise<void>;
  /** a file dropped in Review: true when it is a label or project file, which is then loaded (#357) */
  takes: (f: File) => Promise<boolean>;
  /** how many label sets of the opened project file the view does not show */
  otherSets: (hook: unknown) => number;
  /** the text of a label file of this view, with the name of the person and (`anonymous`) without it; `written`: the file is out (#556) */
  labelFile: (
    hook: unknown,
    anonymous?: boolean,
  ) => Promise<{
    named: string;
    omitted: string;
    more: { asset: string; name: string; role: string; text: string; omitted: string }[];
    written: () => void;
  }>;
  /** the project file whose labels a view shows, or null, and: this view shows them now (packages/app/src/saved-shapes.ts, #539) */
  shownIn: (hook: unknown) => { sets: number; same: boolean; id: object } | null;
  /** shows the labels that the open project file has of this image, which has just opened; null: none (#565) */
  openFor: (hook: unknown, asset: string) => Promise<boolean> | null;
  /** the project file that is open: another one is another object */
  idOf: () => object | null;
  follow: (hook: unknown, p: { sets: number; same: boolean; id: object }) => void;
  readonly last: { ok: boolean; msg: string } | null;
  readonly busy: boolean;
}
/** the mode a loaded project opens in */
export function modeAfterLoad(savedUi: Record<string, unknown> | null | undefined, now?: string): string;
