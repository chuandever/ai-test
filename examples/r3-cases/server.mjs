#!/usr/bin/env node
// 本地桩站点：为只读用例夹具提供可复现的只读页面。不连接任何内网系统。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const template = fs.readFileSync(path.join(here, 'stub.html'), 'utf8');

export function createStubServer(port = 0) {
  const state = { variant: '' };
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`);
    if (url.pathname !== '/' && url.pathname !== '/aging') {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    const html = template.replace(
      '</head>',
      `<script>window.FIXTURE_VARIANT=${JSON.stringify(state.variant)};</script></head>`,
    );
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  return {
    server,
    setVariant(variant) {
      state.variant = variant;
    },
    listen() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          const address = server.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        });
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4199);
  const stub = createStubServer(port);
  stub.listen().then((actual) => {
    console.log(`桩页面：http://127.0.0.1:${actual}/aging`);
  });
}