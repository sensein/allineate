// The per-test time limit (tests/browser/watchdog.mjs, issue #95), without a browser: child node processes preload the watchdog the
// way CI does and run small scripts from a scratch tests/browser/ folder. A hanging *_test.mjs is stopped within its limit with a line
// naming it; a test that finishes is not kept alive; scripts that are not tests/browser/*_test.mjs, and a limit of 0, are left alone.
// Also the time limit of each Playwright call (tests/browser/guard.mjs, issue #184), on a stand-in for a Playwright class that never
// answers; tests/browser/guard_selftest.mjs does the same with a real browser.
// Run: node tests/browser/watchdog_test.mjs (a few seconds)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patchMethods, guarded, callTimeoutMs, hooks, killTrees, MARK } from './guard.mjs';

const WATCHDOG = pathToFileURL(fileURLToPath(new URL('./watchdog.mjs', import.meta.url))).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watchdog-test-'));
const write = (rel, text) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const HANG = "console.log('started'); setInterval(() => {}, 1000);\n";            // an await on the browser that never returns, as far as node can tell
const hangTest = write('tests/browser/hang_test.mjs', HANG), quickTest = write('tests/browser/quick_test.mjs', "console.log('done');\n");
const hangHelper = write('tests/browser/hang.mjs', HANG), hangElsewhere = write('scripts/hang_test.mjs', HANG);

let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
/** run `node <script>` with the watchdog preloaded; kill it after `killAfterMs` if it is still running */
function run(script, env, { viaNodeOptions = false, killAfterMs = 4000 } = {}) {
  return new Promise((resolve) => {
    const base = { ...process.env, ...env };
    delete base.GITHUB_ACTIONS; if (env.GITHUB_ACTIONS) base.GITHUB_ACTIONS = env.GITHUB_ACTIONS;
    if (viaNodeOptions) base.NODE_OPTIONS = `--import=${WATCHDOG}`; else delete base.NODE_OPTIONS;
    const args = viaNodeOptions ? [script] : [`--import=${WATCHDOG}`, script];
    const p = spawn(process.execPath, args, { env: base, stdio: ['ignore', 'pipe', 'pipe'] }), t0 = Date.now();
    let out = '', err = '', killed = false;
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => { killed = true; p.kill('SIGKILL'); }, killAfterMs);
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err, killed, ms: Date.now() - t0 }); });
  });
}
const brief = (r) => JSON.stringify({ code: r.code, killed: r.killed, ms: r.ms, out: r.out.slice(0, 200), err: r.err.slice(0, 300) });

let r = await run(hangTest, { E2E_TEST_MINUTES: '0.02' });                       // 1.2 s
check('a hanging test is stopped within its limit, exit 124, with a line naming the test and the limit',
  !r.killed && r.code === 124 && r.ms >= 1000 && /^TIMEOUT {2}hang_test\.mjs did not finish within its time limit of 0\.02 min/m.test(r.err) && !/::error/.test(r.out), brief(r));
r = await run(hangTest, { E2E_TEST_MINUTES: '0.02', GITHUB_ACTIONS: 'true' }, { viaNodeOptions: true });
check('preloaded through NODE_OPTIONS (as in CI), on GitHub Actions it also writes an error annotation',
  !r.killed && r.code === 124 && /^::error title=End-to-end test time limit::hang_test\.mjs did not finish/m.test(r.out) && /^TIMEOUT {2}hang_test\.mjs/m.test(r.err), brief(r));
const now = () => Date.now() / 1000;
r = await run(hangTest, { E2E_TEST_MINUTES: '12', E2E_JOB_ENDS: String(now() + 1.5) });
check('a test that hangs when its job has to end is stopped by name, long before its own limit',
  !r.killed && r.code === 124 && r.ms >= 1000 && /^TIMEOUT {2}hang_test\.mjs was still running when its job had to end/m.test(r.err), brief(r));
r = await run(hangTest, { E2E_JOB_ENDS: String(now() - 60) });
check('   and at once when that time is over, which is the fault of the tests before it',
  !r.killed && r.code === 124 && r.ms < 3000 && /^TIMEOUT {2}hang_test\.mjs started when its job already had to end .*: the tests before it took too long/m.test(r.err), brief(r));
r = await run(hangTest, { E2E_TEST_MINUTES: '0.02', E2E_JOB_ENDS: String(now() + 600) });
check('   the test\'s own limit counts when it comes first', !r.killed && r.code === 124 && /within its time limit of 0\.02 min/.test(r.err), brief(r));
r = await run(quickTest, {});
check('a test that finishes exits at once with its own status and no watchdog output (the timer is unref\'d)',
  !r.killed && r.code === 0 && r.out === 'done\n' && r.err === '' && r.ms < 3000, brief(r));
r = await run(quickTest, { E2E_TEST_MINUTES: 'soon' });
check('a limit that is not a number is reported and the default is used', !r.killed && r.code === 0 && /E2E_TEST_MINUTES="soon" is not a number of minutes; using 20/.test(r.err), brief(r));
for (const [name, script, env] of [['a script in tests/browser that is not *_test.mjs', hangHelper, { E2E_TEST_MINUTES: '0.02' }],
  ['a *_test.mjs outside tests/browser', hangElsewhere, { E2E_TEST_MINUTES: '0.02' }], ['a test with E2E_TEST_MINUTES=0 (limit off)', hangTest, { E2E_TEST_MINUTES: '0' }]]) {
  r = await run(script, env, { viaNodeOptions: true, killAfterMs: 3000 });
  check(`${name} is left alone`, r.killed && r.out === 'started\n' && !/TIMEOUT/.test(r.err), brief(r));
}
// ---- the time limit of a Playwright call, on a stand-in class (evaluate ignores Playwright's setDefaultTimeout: it needs the race)
process.env.E2E_CALL_TIMEOUT_S = '0.4';
class FakePage { evaluate(fn) { return fn(); } fill() { return new Promise(() => {}); } goto() { return new Promise(() => {}); } click() { return new Promise(() => {}); } close() { return Promise.resolve('closed'); } }
patchMethods(FakePage.prototype, 'page', ['evaluate', 'click', 'close', 'fill', 'goto']);
const fake = new FakePage(), errWrite = process.stderr.write.bind(process.stderr);
let seen = ''; process.stderr.write = (c) => { seen += c; return true; };                 // the report of the hang goes to stderr
const attempt = async (fn) => { const t0 = Date.now(); try { return { ms: Date.now() - t0, value: await fn() }; } catch (e) { return { ms: Date.now() - t0, msg: e.message }; } };
r = await attempt(() => fake.evaluate(() => new Promise(() => {})));
process.stderr.write = errWrite;
check('a hanging evaluate fails within the call limit with the call named (E2E-TIMEOUT page.evaluate)',
  r.msg && r.ms >= 350 && r.ms < 3000 && r.msg.startsWith(`${MARK} page.evaluate(`) && /did not return within 0\.4 s \(E2E_CALL_TIMEOUT_S/.test(r.msg), JSON.stringify(r));
check('the report names the hung call and the last check', new RegExp(`^${MARK}: page\\.evaluate\\(`, 'm').test(seen) && /last check: /.test(seen), seen.slice(0, 200));
r = await attempt(() => fake.click());
check('a later call on the same page fails at once, not after another limit', r.msg && r.ms < 200 && /stopped answering earlier/.test(r.msg), JSON.stringify(r));
r = await attempt(() => fake.close());
check('close is still attempted on a page that stopped answering', r.value === 'closed', JSON.stringify(r));
const fine = new FakePage();
r = await attempt(() => fine.evaluate(() => 7));
check('a call that returns passes its value through', r.value === 7, JSON.stringify(r));
// evaluate's argument is the page function's, never options: {timeout} there must not extend the limit
let fresh = new FakePage(); process.stderr.write = () => true;
r = await attempt(() => fresh.evaluate((o) => new Promise(() => {}), { timeout: 60000 }));
check('a "timeout" key in evaluate\'s argument does not extend the limit', r.msg && r.ms < 3000 && r.msg.startsWith(MARK), JSON.stringify(r));
// calls that legitimately take minutes (the allowlist) get the slow limit; everything else keeps the short one
process.env.E2E_SLOW_CALL_TIMEOUT_S = '1.2';
fresh = new FakePage();
r = await attempt(() => fresh.evaluate(() => { /* __hwNg.runPython(code) */ return new Promise(() => {}); }));
const slowMs = r.ms; fresh = new FakePage();
r = await attempt(() => fresh.evaluate(() => new Promise(() => {})));
check('a call that runs Python gets the slow limit (E2E_SLOW_CALL_TIMEOUT_S), others the call limit', slowMs >= 1100 && slowMs < 3000 && r.ms < 900, `${slowMs} ms vs ${r.ms} ms`);
// what is typed or filled and the path of a URL are not shown in the message
fresh = new FakePage();
r = await attempt(() => fresh.fill('#pw', 'hunter2'));
const r2 = await attempt(() => new FakePage().goto('https://example.org/a/path?token=abc'));
check('messages show the selector and the URL origin only, never the filled value or the URL path',
  /fill\("#pw", …\)/.test(r.msg) && !/hunter2/.test(r.msg) && /goto\(https:\/\/example\.org\)/.test(r2.msg) && !/token|a\/path/.test(r2.msg), `${r.msg} | ${r2.msg}`);
process.stderr.write = errWrite;
// a close that stalls in Chromium's teardown (after the checks) is a warning, the browser is killed and the test goes on
process.env.E2E_CLOSE_TIMEOUT_S = '0.3'; process.env.E2E_CALL_TIMEOUT_S = '0.4';
class FakeBrowser { close() { return new Promise(() => {}); } newPage() { return new Promise(() => {}); } }
class FakeContext { close() { return new Promise(() => {}); } }
patchMethods(FakeBrowser.prototype, 'browser', ['close', 'newPage']); patchMethods(FakeContext.prototype, 'context', ['close']);
const killedFor = []; let killed = 0; hooks.kill = (b) => { killedFor.push(b); return ++killed; }; seen = ''; process.stderr.write = (c) => { seen += c; return true; };
const bA = new FakeBrowser(), bB = new FakeBrowser(); bA.browser = () => bA; const ctxB = new FakeContext(); ctxB.browser = () => bB;
const t0c = Date.now(); r = await attempt(() => bA.close()); r.ms = Date.now() - t0c; const rc = await attempt(() => ctxB.close()); const closeOut = seen; const rn = await attempt(() => new FakeBrowser().newPage());
process.stderr.write = errWrite;
check('a browser.close / context.close that stalls warns, kills the browser and goes on (no failure, no E2E-TIMEOUT)',
  !r.msg && !rc.msg && r.ms < 1500 && killed === 2 && /^WARN {2}browser\.close did not return/m.test(closeOut) && /^WARN {2}context\.close did not return/m.test(closeOut) && !closeOut.includes(MARK), `${JSON.stringify(r)} ${JSON.stringify(rc)} ${killed} | ${closeOut.slice(0, 300)}`);
check('each stalled close kills its own browser only (bA for bA.close(), bB for ctxB.close()), never the other one', killedFor.length === 2 && killedFor[0] === bA && killedFor[1] === bB);
// real processes: killing the tree of one stand-in browser leaves the other (and its children) alive
const mk = () => spawn('sh', ['-c', 'sleep 60 & sleep 60 & wait'], { stdio: 'ignore' });
const pA = mk(), pB = mk(); await new Promise((res) => setTimeout(res, 500));
const nk = killTrees([pA.pid]); await new Promise((res) => setTimeout(res, 300));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
check('killTrees kills one process tree (root and children) and leaves another browser\'s tree alive', nk >= 3 && !alive(pA.pid) && alive(pB.pid), `${nk} killed`);
killTrees([pB.pid]);
check('a hung call in a test (browser.newPage) still fails hard', rn.msg && rn.msg.startsWith(MARK), JSON.stringify(rn));
process.env.E2E_CALL_TIMEOUT_S = '0';
// E2E_CALL_TIMEOUT_S=0 turns the limit off; a value that is not a number is rejected, not ignored
process.env.E2E_CALL_TIMEOUT_S = '0';
check('E2E_CALL_TIMEOUT_S=0 means no limit', callTimeoutMs() === Infinity && (await guarded('page.evaluate', {}, async () => 5)) === 5);
process.env.E2E_CALL_TIMEOUT_S = 'soon';
let bad = ''; try { callTimeoutMs(); } catch (e) { bad = e.message; }
check('a bad E2E_CALL_TIMEOUT_S is rejected loudly', /E2E_CALL_TIMEOUT_S="soon" is not a number of seconds/.test(bad), bad);
fs.rmSync(dir, { recursive: true, force: true });
console.log(`watchdog: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
