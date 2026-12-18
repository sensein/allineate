// Serve an assembled site tree (scripts/assemble_pages.sh) on 127.0.0.1 for local testing, as GitHub Pages would serve it.
//   node scripts/serve_site.mjs <site-dir> [port]        (port 0 or omitted: a free port is chosen)
// Prints one line "serving <dir> at http://127.0.0.1:<port>/" once it listens (scripts/e2e.sh reads the URL from it).
// Only files under <site-dir> are served; a directory serves its index.html. Node standard library only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.py': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** Map a request URL to a file under root, or null if it falls outside root or names no file. */
export function resolveRequest(root, url) {
  let rel;
  try {
    rel = decodeURIComponent(String(url).split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  let f = path.resolve(root, '.' + (rel.startsWith('/') ? rel : '/' + rel));
  if (f !== root && !f.startsWith(root + path.sep)) return null;
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  return fs.existsSync(f) && fs.statSync(f).isFile() ? f : null;
}

export function serve(dir, port = 0) {
  const root = path.resolve(dir);
  const srv = http.createServer((req, res) => {
    const f = resolveRequest(root, req.url);
    if (!f) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir || !fs.existsSync(path.join(dir, 'index.html'))) {
    console.error('usage: node scripts/serve_site.mjs <assembled-site-dir> [port]  (the directory must hold index.html)');
    process.exit(2);
  }
  const srv = await serve(dir, +(process.argv[3] || 0));
  console.log(`serving ${path.resolve(dir)} at http://127.0.0.1:${srv.address().port}/`);
  const stop = () => process.exit(0);   // open keep-alive connections from the browser would hold srv.close() back
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
