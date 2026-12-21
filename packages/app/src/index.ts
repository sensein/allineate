// @hwseg/app: the shell: UI modes, channel manager, sidebar, Python workbench.
// The UI modes (issue #19) live in ./modes (built to demo/modes.js); the rest of the shell is still the pilot demo/shell.js
// (see docs/dev/ARCHITECTURE.md for the boundaries and the migration order).
export * from './modes/state.js';
export * from './modes/review.js';
