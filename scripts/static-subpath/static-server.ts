import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

// W0's GitHub Pages model: only a real directory gets an add-slash 301.
// Keep the query spelling intact and never rewrite a missing URL to a document.
export function staticServer(root, requests = []) {
  return createServer(async (request, response) => {
    const url = request.url;
    const queryStart = url.indexOf('?');
    const path = queryStart < 0 ? url : url.slice(0, queryStart);
    const query = queryStart < 0 ? '' : url.slice(queryStart);
    const entry = { method: request.method, url };
    requests.push(entry);
    const reply = (status, body = '', headers = {}) => {
      entry.status = status;
      response.writeHead(status, headers);
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (request.method !== 'GET' && request.method !== 'HEAD') return reply(405);
    try {
      const decoded = decodeURIComponent(path);
      if (
        decoded.includes('\\') ||
        decoded.split('/').some((segment) => segment === '..' || segment === '.')
      )
        return reply(404);
      let file = resolve(root, '.' + decoded);
      const fromRoot = relative(root, file);
      if (isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep))
        return reply(404);
      if ((await stat(file)).isDirectory()) {
        if (!path.endsWith('/')) return reply(301, '', { location: path + '/' + query });
        file = join(file, 'index.html');
      }
      return reply(200, await readFile(file), {
        'content-type': types[extname(file)] || 'application/octet-stream',
      });
    } catch {
      return reply(404, 'Not Found', { 'content-type': 'text/plain' });
    }
  });
}

export async function listen(server) {
  await new Promise((accept, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', accept);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

export async function close(server) {
  server.closeAllConnections();
  await new Promise((accept) => server.close(accept));
}
