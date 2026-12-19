// @hwseg/app: the shell: UI modes, channel manager, sidebar, Python workbench.
// The pilot modules move here step by step (see docs/dev/ARCHITECTURE.md for the boundaries and the migration order). New so far:
// the review panel for Python code the person did not type (issue #67, review.ts + review-panel.ts), built into demo/review.js;
// what copied links and exported label files carry (issue #76, share.ts + share-dialog.ts), built into demo/share.js.
export * from './review-panel.js';
export * from './share-dialog.js';
