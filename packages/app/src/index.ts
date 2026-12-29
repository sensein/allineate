// @allineate/app: the shell: UI modes, channel manager.
// The UI modes (issue #19) live in ./modes (built to packages/app/site/modes.js); the channel manager's pure logic (issue #18) lives in
// ./channels (built to packages/app/site/channels.js, which packages/app/site/channels-ui.js imports); the rest of the shell is still the pilot
// packages/app/site/shell.js (see docs/dev/ARCHITECTURE.md for the boundaries and the migration order).
export * from './modes/state.js';
export * from './modes/review.js';
export * from './channels.js';
// The review panel for Python code the person did not type (issue #67, review.ts + review-panel.ts; built into packages/app/site/review.js),
// under its own name: Review mode (./modes/review.js) reviews model output and has types of the same names.
export * as pythonReview from './review-panel.js';
// What copied links and exported label files carry (issue #76, share.ts + share-dialog.ts; built into packages/app/site/share.js).
export * from './share-dialog.js';
