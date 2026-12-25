// A site with pull request previews as a deployment holds them (#378): put together by the script that deploys
// (scripts/pr_previews.py place), which leaves out of each preview the runtimes the live site has too.
import { execFileSync } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../scripts/pr_previews.py');

/**
 * @param {string} site the live site (an assembled tree; previews it holds are left out)
 * @param {Record<number, { from?: string, edit?: (dir: string) => void }>} previews by pull request number: the tree its CI built
 *   (default: the live site's), and what the pull request changed in it
 * @returns {{ dir: string, shared: Record<number, string[]>, remove: () => void }} shared: the runtimes each preview has no copy of
 */
export function placed(site, previews) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'placed-')), dir = path.join(tmp, 'site'), manifest = path.join(tmp, 'manifest.json');
  const copy = (from, to) => { const root = path.resolve(from); fs.cpSync(root, to, { recursive: true, filter: (f) => !(path.dirname(f) === root && /^pr-(\d+|previews\.json)$/.test(path.basename(f))) }); };
  try {
    copy(site, dir);
    for (const [n, p] of Object.entries(previews)) { const to = path.join(tmp, 'previews', `pr-${n}`); copy(p.from || site, to); if (p.edit) p.edit(to); }
    fs.writeFileSync(path.join(tmp, 'previews/pr-previews.json'), JSON.stringify({ previews: Object.keys(previews).map((n) => ({ pr: +n, sha: '', run_id: 1, bytes: 1 })), skipped: [] }));
    execFileSync(process.env.PYTHON || 'python3', [SCRIPT, 'place', '--previews', path.join(tmp, 'previews'), '--site', dir, '--manifest', manifest], { stdio: 'inherit' });
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (m.previews.length !== Object.keys(previews).length) throw new Error(`not every preview was placed: ${JSON.stringify(m.skipped)}`);
    return { dir, shared: Object.fromEntries(m.previews.map((p) => [p.pr, p.shared])), remove: () => fs.rmSync(tmp, { recursive: true, force: true }) };
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
}
