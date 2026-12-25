import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const ANSWER_LIMIT_MS = 120_000;
const QUESTIONS = {
  r2modman: { method: 'known_games', read: (games) => ({ games, failed: [] }) },
  vortex: { method: 'games', read: (answer) => answer },
};

function ask(engineFile, root, method) {
  return new Promise((done, fail) => {
    const engine = spawn(process.execPath, [engineFile], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
    const timer = setTimeout(() => {
      engine.kill();
      fail(new Error(`the engine did not answer "${method}" in time`));
    }, ANSWER_LIMIT_MS);
    const finish = (settle, value) => {
      clearTimeout(timer);
      engine.stdin.end();
      settle(value);
    };
    engine.on('error', (error) => finish(fail, error));
    engine.on('close', (code) => finish(fail, new Error(`the engine ended (exit ${code}) before answering "${method}"`)));
    createInterface({ input: engine.stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.error) finish(fail, new Error(`the engine answered "${message.error.message}"`));
      else if (message.id === 2) finish(done, message.result);
    });
    const requests = [{ id: 1, method: 'init', params: { root } }, { id: 2, method, params: {} }];
    engine.stdin.write(requests.map((request) => `${JSON.stringify(request)}\n`).join(''));
  });
}

export async function gamesOf(name, engineFile) {
  const { method, read } = QUESTIONS[name];
  const root = mkdtempSync(join(tmpdir(), 'engine-games-'));
  try {
    const { games, failed } = read(await ask(engineFile, root, method));
    return { games: games.map((game) => game.id).sort(), failed };
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

export function requireEveryGame(expected, { games, failed }) {
  if (failed.length) throw new Error(`Add-ons that do not load: ${failed.map((each) => JSON.stringify(each)).join(', ')}`);
  const supported = new Set(games);
  const missing = expected.filter((id) => !supported.has(id));
  if (missing.length) throw new Error(`Games the pinned version supports and this one does not: ${missing.join(', ')}`);
  console.log(`Every one of the ${expected.length} known games is there (${games.length} in all).`);
}

if (import.meta.main) {
  const [name, engineFile, listFile, write] = process.argv.slice(2);
  if (!listFile || !(name in QUESTIONS)) {
    console.error('usage: node builder/games.mjs <r2modman|vortex> <engine.cjs> <games.json> [--write]');
    process.exit(2);
  }
  const found = await gamesOf(name, resolve(engineFile));
  if (write === '--write') writeFileSync(listFile, `${JSON.stringify(found.games, null, 2)}\n`);
  requireEveryGame(JSON.parse(readFileSync(listFile, 'utf8')), found);
}
