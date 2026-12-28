// The other half of view_settings_test.mjs (#547): the sets of views on slab 98, two other slabs at once, and low windows. It has a file of its
// own, so that it is a step of its own in CI, in another group. Env: SITE, SHOT_DIR, PORT
process.env.PART = 'slabs'; process.env.PORT ||= '8470';
await import('./view_settings_test.mjs');
