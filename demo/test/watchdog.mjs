// A time limit per end-to-end test (issue #95). CI preloads this module into every node process of the e2e job
// (NODE_OPTIONS=--import=<absolute path of this file>). It arms only in a process whose main script is demo/test/<name>_test.mjs,
// so npm, the Playwright install and build scripts are unaffected. A test still running after E2E_TEST_MINUTES (default 20;
// 0 turns the limit off) is stopped: one line names the test and the limit, and the process exits with status 124 (as
// coreutils `timeout` does), so the step fails within minutes instead of using up the job. Playwright kills the browser it
// launched when the process exits. The timer is unref'd: it never keeps a finished test alive.
// A hang in an e2e test is an await on the browser (the event loop is idle), so the timer fires; a busy loop in the test's own
// code would block it.
// Run locally: NODE_OPTIONS=--import=$PWD/demo/test/watchdog.mjs node demo/test/smoke_test.mjs
const DEFAULT_MINUTES = 20;
const test = /[\\/]demo[\\/]test[\\/]([^\\/]+_test\.mjs)$/.exec(process.argv[1] || '');
if (test) {
  const raw = (process.env.E2E_TEST_MINUTES || '').trim();
  let minutes = raw === '' ? DEFAULT_MINUTES : Number(raw);
  if (!Number.isFinite(minutes) || minutes < 0) {
    process.stderr.write(`watchdog: E2E_TEST_MINUTES=${JSON.stringify(raw)} is not a number of minutes; using ${DEFAULT_MINUTES}\n`);
    minutes = DEFAULT_MINUTES;
  }
  if (minutes > 0) {
    const timer = setTimeout(() => {
      const msg = `${test[1]} did not finish within its time limit of ${minutes} min (E2E_TEST_MINUTES); stopping it`;
      if (process.env.GITHUB_ACTIONS === 'true') process.stdout.write(`::error title=End-to-end test time limit::${msg}\n`);
      process.stderr.write(`TIMEOUT  ${msg}\n`);
      process.exit(124);
    }, Math.min(minutes * 60000, 2 ** 31 - 1));                                  // setTimeout's longest delay (24.8 days)
    timer.unref();
  }
}
