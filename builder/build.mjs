import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ENGINE_NAMES, ROOT, folderOf, isCommit, patchesOf, pinOf, versionOfTag } from './engines.mjs';
import { gamesOf, requireEveryGame } from './games.mjs';
import { pack } from './pack.mjs';
import { run, runNode } from './run.mjs';
import { testEngine } from './test-engine.mjs';

const NPM = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const PNPM = join(ROOT, 'builder', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs');

function npmInstall(folder) {
  runNode([NPM, 'ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: folder });
}

function fetchUpstream(repo, commit, folder) {
  run('git', ['init', '--quiet', folder]);
  run('git', ['-C', folder, 'config', 'core.autocrlf', 'false']);
  run('git', ['-C', folder, 'config', 'core.longpaths', 'true']);
  run('git', ['-C', folder, 'fetch', '--quiet', '--depth', '1', `https://github.com/${repo}.git`, commit]);
  run('git', ['-C', folder, '-c', 'advice.detachedHead=false', 'checkout', commit]);
}

function applyPatches(name, folder) {
  for (const patch of patchesOf(name)) run('git', ['-C', folder, 'apply', patch]);
}

function copySource(name, version, commit, folder) {
  cpSync(folderOf(name), folder, { recursive: true, filter: (path) => !path.includes('node_modules') });
  const pin = JSON.parse(readFileSync(join(folder, 'upstream.json'), 'utf8'));
  writeFileSync(join(folder, 'upstream.json'), `${JSON.stringify({ ...pin, version, commit }, null, 2)}\n`);
}

const STEPS = {
  r2modman({ source, upstream, engineFolder, packagesFile }) {
    if (!existsSync(PNPM)) npmInstall(join(ROOT, 'builder'));
    runNode([PNPM, 'install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'], { cwd: upstream });
    const engineFile = join(engineFolder, 'engine.cjs');
    runNode([join(source, 'engine', 'build.mjs'), upstream, engineFile, `--packages=${packagesFile}`]);
    testEngine(join(source, 'engine', 'test'), { R2MODMAN_UPSTREAM_DIR: upstream, R2MODMAN_ENGINE: engineFile });
  },
  vortex({ source, upstream, engineFolder, packagesFile, work }) {
    npmInstall(join(source, 'engine'));
    const build = join(source, 'engine', 'build.mjs');
    const testEngineFolder = join(work, 'test-engine');
    runNode([build, upstream, testEngineFolder, '--with-test-extensions']);
    testEngine(join(source, 'engine', 'test'), { VORTEX_ENGINE_DIR: testEngineFolder });
    runNode([build, upstream, engineFolder, `--packages=${packagesFile}`]);
  },
};

async function build(name, version, commit, outFolder) {
  const work = join(ROOT, 'work', `${name}-${version}`);
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  mkdirSync(work, { recursive: true });
  const paths = {
    work,
    source: join(work, 'source'),
    upstream: join(work, 'upstream'),
    engineFolder: join(work, 'engine'),
    packagesFile: join(work, 'packages.json'),
  };
  fetchUpstream(pinOf(name).repo, commit, paths.upstream);
  applyPatches(name, paths.upstream);
  copySource(name, version, commit, paths.source);
  STEPS[name](paths);
  const known = JSON.parse(readFileSync(join(folderOf(name), 'games.json'), 'utf8'));
  requireEveryGame(known, await gamesOf(name, join(paths.engineFolder, 'engine.cjs')));
  pack({ name, version, commit, engineFolder: paths.engineFolder, packagesFile: paths.packagesFile, outFolder });
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { version: { type: 'string' }, commit: { type: 'string' }, out: { type: 'string', default: join(ROOT, 'out') } },
});
const [name] = positionals;
const pin = ENGINE_NAMES.includes(name) ? pinOf(name) : {};
const version = versionOfTag(values.version ?? pin.version);
const commit = values.commit ?? (version === pin.version ? pin.commit : undefined);
if (!version || !isCommit(commit)) {
  console.error('usage: node builder/build.mjs <r2modman|vortex> [--version <version> --commit <full commit>] [--out <folder>]');
  process.exit(2);
}
await build(name, version, commit, resolve(values.out));
