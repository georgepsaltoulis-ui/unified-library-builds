// getBuffer against a local server, without the built engine: a download that stops
// sending gives up instead of holding the engine's queue; a slow one that keeps moving
// still finishes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

process.env.UNIFIED_LIBRARY_NET_STALL_MS = '300';
const { getBuffer, inOrder } = await import('../src/net.ts');

function serve(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const url = (server, path) => `http://127.0.0.1:${server.address().port}${path}`;

test('a download that stops sending gives up', { timeout: 10_000 }, async () => {
  const open = [];
  const server = await serve((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.write('[');
    open.push(res);
  });
  try {
    const started = Date.now();
    await assert.rejects(getBuffer(url(server, '/index'), 2));
    assert.ok(Date.now() - started < 5_000);
  } finally {
    for (const res of open) res.destroy();
    server.close();
  }
});

test('a slow download that keeps sending finishes', { timeout: 10_000 }, async () => {
  const server = await serve((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    let sent = 0;
    const tick = setInterval(() => {
      sent += 1;
      if (sent < 8) return void res.write(' ');
      clearInterval(tick);
      res.end('[]');
    }, 150);
  });
  try {
    const body = await getBuffer(url(server, '/index'), 1);
    assert.equal(body.toString().trim(), '[]');
  } finally {
    server.close();
  }
});

test('inOrder reads a few at a time and hands the results over in order', async () => {
  let running = 0;
  let most = 0;
  const read = async (n) => {
    most = Math.max(most, ++running);
    await new Promise((r) => setTimeout(r, n % 2 ? 1 : 15));
    running--;
    return n * 10;
  };
  const got = [];
  for await (const v of inOrder([1, 2, 3, 4, 5, 6, 7], 3, read)) got.push(v);
  assert.deepEqual(got, [10, 20, 30, 40, 50, 60, 70]);
  assert.equal(most, 3);
});

test('inOrder stops at the first failure', async () => {
  const seen = [];
  await assert.rejects(async () => {
    for await (const v of inOrder([1, 2, 3], 2, async (n) => (n === 2 ? Promise.reject(new Error('down')) : n))) seen.push(v);
  }, /down/);
  assert.deepEqual(seen, [1]);
});
