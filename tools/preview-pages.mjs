// Simulate a project Pages site with no custom response headers.
import { createServer } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../dist/', import.meta.url));
const base = '/claude-prototype/';
const types = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
};
export async function preview(port = 0) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const fail = () => {
      res.writeHead(404);
      res.end('Not found');
    };
    if (!path.startsWith(base) || !['GET', 'HEAD'].includes(req.method)) return fail();
    let file;
    try {
      file = resolve(root, decodeURIComponent(path.slice(base.length)) || 'index.html');
    } catch {
      return fail();
    }
    if (!file.startsWith(root) || file.split(sep).includes('..')) return fail();
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return fail();
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'Content-Length': stat.size,
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file)
      .on('error', () => res.destroy())
      .pipe(res);
  });
  await new Promise((accept, reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', accept),
  );
  return { server, url: 'http://127.0.0.1:' + server.address().port + base };
}
if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await preview(Number(process.env.PORT || 6094));
  console.log(url);
}
