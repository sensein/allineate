// @hwseg/app: the shell: UI modes, channel manager, sidebar, Python workbench.
// The UI modes (issue #19) live in ./modes (built to demo/modes.js); the channel manager's pure logic (issue #18) lives in
// ./channels (built to demo/channels.js, which demo/channels-ui.js imports); the rest of the shell is still the pilot
// demo/shell.js (see docs/dev/ARCHITECTURE.md for the boundaries and the migration order).
export * from './modes/state.js';
export * from './modes/review.js';
export * from './channels.js';
// both name a type Preset: the modes' Compare preset keeps the name, the channel preset is ChannelPreset
export type { Preset } from './modes/state.js';
export type { Preset as ChannelPreset } from './channels.js';
// The review panel for Python code the person did not type (issue #67, review.ts + review-panel.ts; built into demo/review.js),
// under its own name: Review mode (./modes/review.js) reviews model output and has types of the same names.
export * as pythonReview from './review-panel.js';
// What copied links and exported label files carry (issue #76, share.ts + share-dialog.ts; built into demo/share.js).
export * from './share-dialog.js';
