// A time limit per end-to-end test (issue #95). CI preloads this module into every node process of the e2e job
// (NODE_OPTIONS=--import=<absolute path of this file>). It arms only in a process whose main script is tests/browser/<name>_test.mjs,
// so npm, the Playwright install and build scripts are unaffected. A test still running after E2E_TEST_MINUTES (default 20;
// 0 turns the limit off) is stopped: one line names the test and the limit, and the process exits with status 124 (as
// coreutils `timeout` does), so the step fails within minutes instead of using up the job. Playwright kills the browser it
// launched when the process exits. The timer is unref'd: it never keeps a finished test alive.
// E2E_JOB_ENDS (seconds since 1970; ci.yml sets it when a shard starts) shortens the limit: a test that hangs late in its shard is
// stopped by name too, before the time limit of the whole job ends it without a word (issue #414).
// A hang in an e2e test is an await on the browser (the event loop is idle), so the timer fires; a busy loop in the test's own
// code would block it.
// Two more things, once Playwright is there (guard.mjs, issue #184): every Playwright call gets a time limit of its own
// (E2E_CALL_TIMEOUT_S, default 90 s) and fails naming the call and the last check; and when this limit, or SIGTERM from
// `timeout`, stops the test, the last check, the browser console tail and a screenshot (if the page answers) are printed first.
// Run locally: NODE_OPTIONS=--import=$PWD/tests/browser/watchdog.mjs node tests/browser/smoke_test.mjs
const DEFAULT_MINUTES = 20;
const test = /[\\/]tests[\\/]browser[\\/]([^\\/]+_test\.mjs)$/.exec(process.argv[1] || '');
if (test) {
  const raw = (process.env.E2E_TEST_MINUTES || '').trim();
  let minutes = raw === '' ? DEFAULT_MINUTES : Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) {
    process.stderr.write(`watchdog: E2E_TEST_MINUTES=${JSON.stringify(raw)} is not a number of minutes; using ${DEFAULT_MINUTES}\n`);
    minutes = DEFAULT_MINUTES;
  }
  const guard = await import('./guard.mjs'), guarding = await guard.installGuard();   // false without Playwright: nothing to guard
  const stop = async (msg, code) => {
    const hard = setTimeout(() => process.exit(code), 30000);                      // the report must not hold the exit back
    if (guarding) await guard.stopReport(msg).catch(() => {});
    clearTimeout(hard); process.exit(code);
  };
  if (guarding) process.once('SIGTERM', () => { stop(`${test[1]} was stopped by SIGTERM (an outer time limit)`, 124); });
  if (minutes > 0) {
    const left = ((Number(process.env.E2E_JOB_ENDS) || Infinity) * 1000 - Date.now()) / 60000, late = left < minutes;
    if (late) minutes = Math.max(left, 0);
    const timer = setTimeout(() => {
      const msg = late && !minutes ? `${test[1]} started when its job already had to end (E2E_JOB_ENDS): the tests before it took too long; stopping it`
        : late ? `${test[1]} was still running when its job had to end (E2E_JOB_ENDS), after ${minutes.toFixed(1)} min; stopping it`
        : `${test[1]} did not finish within its time limit of ${minutes} min (E2E_TEST_MINUTES); stopping it`;
      if (process.env.GITHUB_ACTIONS === 'true') process.stdout.write(`::error title=End-to-end test time limit::${msg}\n`);
      process.stderr.write(`TIMEOUT  ${msg}\n`);
      stop(msg, 124);
    }, Math.min(minutes * 60000, 2 ** 31 - 1));                                  // setTimeout's longest delay (24.8 days)
    timer.unref();
  }
}
