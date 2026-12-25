// Types for the page glue demo/project-ui.js (issue #22), so tests can drive its real load and save handlers.
export interface ProjectUiHook {
  ready: boolean;
  viewState: () => unknown;
  trace: {
    readonly rev: number;
    info: () => { grid: unknown; edits: number; doc: string };
    clear: () => void;
    loadJson: (text: string) => Promise<{ blocks: number; outlines: number }>;
    exportJson: () => Promise<string>;
  };
}
export function installProject(opts: {
  $: (id: string) => unknown;
  hook: () => ProjectUiHook | null;
  uiState: () => Record<string, unknown>;
  restore: (saved: { ui: Record<string, unknown>; ng: unknown }, source?: string) => Promise<void>;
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
  /** says something on the image for a few seconds */
  tell?: (text: string) => void;
}): void;
/** the mode a loaded project opens in */
export function modeAfterLoad(savedUi: Record<string, unknown> | null | undefined): string;
