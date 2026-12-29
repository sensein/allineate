// Self-test of the Playwright call time limit (tests/browser/guard.mjs, issue #184) with a real headless Chromium and no site: a hanging
// page.evaluate / frame.evaluate and a frozen renderer fail within the limit with a message naming the call and the last check,
// the browser console tail and a screenshot are reported, later calls on that page fail at once, and other pages and calls with a
// timeout of their own are left alone. Not an e2e test (no page of the site; not run by scripts/e2e.sh): a few seconds.
// Run: node tests/browser/guard_selftest.mjs   (needs the npm packages and Playwright's Chromium, as the e2e tests do)
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installGuard, consoleTail, hooks, MARK } from './guard.mjs';

process.env.E2E_CALL_TIMEOUT_S = '3';
process.env.SHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-selftest-'));
await installGuard();
let fails = 0;
const check = (name, ok, detail = '') => { if (!ok) fails++; console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' | ' + detail : '')); };
const attempt = async (fn) => { const t0 = Date.now(); try { await fn(); return { ms: Date.now() - t0 }; } catch (e) { return { ms: Date.now() - t0, msg: String(e.message) }; } };
const stderr = [], errWrite = process.stderr.write.bind(process.stderr);
process.stderr.write = (c, ...r) => { stderr.push(String(c)); return errWrite(c, ...r); };

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const page = await browser.newPage(), other = await browser.newPage();
await page.setContent('<title>guard</title><p>hello</p>');
await page.evaluate(() => console.log('console line before the hang'));
check('a call that returns is untouched', (await page.evaluate(() => 6 * 7)) === 42);
console.log('PASS  the step before the hang (0.1 s)');                              // the tests print their checks like this; the guard remembers the last one

let r = await attempt(() => page.evaluate(() => new Promise(() => {})));
check('a hanging page.evaluate fails within the limit, naming the call, the code and the last check',
  r.msg && r.ms >= 2900 && r.ms < 15000 && r.msg.startsWith(MARK) && /page\.evaluate\(.*new Promise/.test(r.msg) && /last check: PASS the step before the hang/.test(r.msg), `${r.ms} ms | ${r.msg}`);
const err = stderr.join('');
check('the report holds the last check and the browser console tail', /last check: PASS the step before the hang/.test(err) && /\[log\] console line before the hang/.test(err) && consoleTail().some((l) => /console line before/.test(l)));
const shots = fs.readdirSync(process.env.SHOT_DIR).filter((f) => /^hang-.*\.png$/.test(f));
check('a screenshot of the page that still answers is saved', shots.length >= 1 && /screenshot: .*hang-/.test(err), shots.join(', '));
r = await attempt(() => page.click('p'));
check('a later call on the same page fails at once', r.msg && r.ms < 1000 && /stopped answering earlier/.test(r.msg) && r.msg.startsWith(MARK), `${r.ms} ms | ${r.msg}`);
r = await attempt(() => other.evaluate(() => 1 + 1));
check('another page of the browser still works', !r.msg, r.msg || '');

const third = await browser.newPage();
r = await attempt(() => third.mainFrame().evaluate(() => new Promise(() => {})));
check('a hanging frame.evaluate fails within the limit, naming frame.evaluate', r.msg && r.ms < 15000 && /^E2E-TIMEOUT (page|frame)\.evaluate\(/.test(r.msg), `${r.ms} ms | ${r.msg}`);

const fourth = await browser.newPage();
r = await attempt(() => fourth.waitForFunction(() => false, null, { timeout: 5000 }));
check('a call with its own timeout keeps it (Playwright\'s error, not ours)', r.msg && r.ms >= 4900 && !r.msg.startsWith(MARK) && /Timeout 5000ms/.test(r.msg), `${r.ms} ms | ${r.msg}`);

const fifth = await browser.newPage();
await fifth.setContent('<p id="x">x</p>');
r = await attempt(() => fifth.locator('#x').evaluate(() => new Promise(() => {})));
check('a hanging locator.evaluate fails within the limit', r.msg && r.ms < 15000 && /^E2E-TIMEOUT locator\.evaluate\(/.test(r.msg), `${r.ms} ms | ${r.msg}`);
const sixth = await browser.newPage();
r = await attempt(() => sixth.evaluate((o) => new Promise(() => {}), { timeout: 60000 }));
check('a "timeout" key in the page function\'s argument does not extend the limit', r.msg && r.ms < 15000 && r.msg.startsWith(MARK), `${r.ms} ms | ${r.msg}`);

const frozen = await browser.newPage();
await frozen.setContent('<p>busy</p>');
r = await attempt(() => frozen.evaluate(() => { for (;;) { /* a renderer that never answers again */ } }));
check('a frozen renderer: the evaluate fails within the limit', r.msg && r.msg.startsWith(MARK) && r.ms < 20000, `${r.ms} ms | ${r.msg}`);
r = await attempt(() => frozen.screenshot({ path: path.join(process.env.SHOT_DIR, 'x.png') }));
check('and a screenshot of it fails at once with the same cause', r.msg && r.msg.startsWith(MARK) && r.ms < 1000, `${r.ms} ms | ${r.msg}`);
const victim = await chromium.launch({ headless: true, args: ['--no-sandbox'] }), bystander = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const bp = await bystander.newPage(); await bp.setContent('<p>alive</p>');
const nKilled = hooks.kill(victim); await new Promise((res) => setTimeout(res, 1500));
check('the teardown remedy kills the stalled browser\'s own processes only: the other browser keeps working, and close() after it returns',
  nKilled >= 1 && !victim.isConnected() && bystander.isConnected() && (await bp.evaluate(() => 6 * 7)) === 42 && !(await attempt(() => victim.close())).msg, `${nKilled} killed`);
await bystander.close();
r = await attempt(() => browser.close());
check('the browser still closes', !r.msg, `${r.ms} ms ${r.msg || ''}`);
fs.rmSync(process.env.SHOT_DIR, { recursive: true, force: true });
console.log(`guard: ${fails ? fails + ' check(s) failed' : 'all checks passed'}`);
process.exit(fails ? 1 : 0);
