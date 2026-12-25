// Engine tests: the engine alone, against two real Vortex game extensions (RimWorld, Kenshi)
// and a FOMOD fixture. Needs a built engine; it FAILS (never skips) when there isn't one:
//
//   git clone --depth 1 --branch v2.12.0 https://github.com/Nexus-Mods/Vortex vortex-src
//   (cd engine && npm ci)
//   node engine/build.mjs vortex-src engine-out --with-test-extensions
//   VORTEX_ENGINE_DIR=$PWD/engine-out node --test engine/test/engine.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const here = dirname(fileURLToPath(import.meta.url));
const dir = process.env.VORTEX_ENGINE_DIR;
if (!dir || !existsSync(join(dir, 'engine.cjs'))) {
  throw new Error(
    'The Vortex engine is not built. Set VORTEX_ENGINE_DIR to the output of `node engine/build.mjs <vortex-src> <out>` ' +
      '(see the top of this file). These tests do not skip.',
  );
}

class Client {
  constructor(env = {}) {
    const lib = join(dir, 'node_modules/@nexusmods/fomod-installer-native/prebuilds/linux-x64');
    this.child = spawn(process.execPath, [join(dir, 'engine.cjs')], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, ...env, LD_LIBRARY_PATH: lib },
    });
    this.next = 1;
    this.pending = new Map();
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      const m = JSON.parse(line);
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(Object.assign(new Error(m.error.message), { code: m.error.code, data: m.error.data })) : p.resolve(m.result);
    });
  }
  call(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }
  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'vortex-engine-'));
const put = (root, rel, text = 'x') => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const copies = (r) => r.instructions.filter((i) => i.type === 'copy').map((i) => [i.source, i.destination]).sort();

describe('vortex engine', () => {
  it('the engine and every extension bundle share one state module, none carries its own copy', () => {
    const shared = 'unified-library-vortex-state';
    assert.ok(existsSync(join(dir, 'node_modules', shared, 'index.js')));
    const bundles = [join(dir, 'engine.cjs'), ...readdirSync(join(dir, 'extensions')).map((f) => join(dir, 'extensions', f))];
    for (const file of bundles) {
      assert.ok(!/src[\\/]state\.ts/.test(readFileSync(file, 'utf8')), `${file} bundles its own state`);
    }
    assert.ok(readFileSync(join(dir, 'engine.cjs'), 'utf8').includes(`require("${shared}")`));
    assert.ok(readFileSync(join(dir, 'extensions', 'test-guard.cjs'), 'utf8').includes(`require("${shared}")`));
  });

  it('refuses a mod path outside the game folder (the mirror is the only place)', async () => {
    const c2 = new Client({ TESTGUARD_OUTSIDE: '1' });
    try {
      await c2.call('init', { root: join(tmp, 'data4') });
      await assert.rejects(c2.call('mod_path', { gameId: 'testguard', gamePath: join(tmp, 'g4') }), /outside the game folder/);
    } finally {
      c2.close();
    }
  });

  it('an extension cannot write into the game folder', async () => {
    const c2 = new Client();
    try {
      await c2.call('init', { root: join(tmp, 'data2') });
      const root = join(tmp, 'guard-archive');
      put(root, 'a.txt');
      const game = join(tmp, 'guard-game');
      mkdirSync(game, { recursive: true });
      await assert.rejects(c2.call('install', { gameId: 'testguard', gamePath: game, extracted: root }), /never writes into a game folder/);
      assert.equal(existsSync(join(game, 'evil.txt')), false);
    } finally {
      c2.close();
    }
  });

  it('a missing extensions folder stays an error until it is repaired, then loads', async () => {
    const c2 = new Client();
    try {
      const extensions = join(dir, `extensions-later-${process.pid}`);
      await c2.call('init', { root: join(tmp, 'data5'), extensions });
      await assert.rejects(c2.call('games'), /extensions were not found/);
      await assert.rejects(c2.call('games'), /extensions were not found/);
      cpSync(join(dir, 'extensions'), extensions, { recursive: true });
      const { games } = await c2.call('games');
      assert.ok(games.some((g) => g.id === 'rimworld'));
    } finally {
      c2.close();
      rmSync(join(dir, `extensions-later-${process.pid}`), { recursive: true, force: true });
    }
  });

  let c;
  before(async () => {
    c = new Client();
    await c.call('init', { root: join(tmp, 'data') });
  });
  after(() => c.close());

  it('lists the games the extensions describe, with their store ids', async () => {
    const { games, failed } = await c.call('games');
    assert.ok(games.length > 50, `only ${games.length} games (failed: ${JSON.stringify(failed)})`);
    const rim = games.find((g) => g.id === 'rimworld');
    assert.equal(rim.name, 'RimWorld');
    assert.deepEqual(rim.steam_app_ids, ['294100']);
    assert.equal(rim.executable, 'RimWorldWin64.exe');
  });

  it('every extension loads, including the five that need UI base classes, enums and filters', async () => {
    const { failed } = await c.call('games');
    assert.deepEqual(failed, []);
    const mustLoad = ['game-kingdomcome-deliverance', 'game-masterchiefcollection', 'game-morrowind', 'game-pillarsofeternity2', 'game-witcher3'];
    const { games } = await c.call('games');
    for (const folder of mustLoad) {
      assert.ok(games.some((g) => g.folder === folder), `${folder} is not in the games list`);
    }
  });

  it('custom mod path: RimWorld and Kenshi put mods in their own folders', async () => {
    const game = join(tmp, 'game');
    assert.deepEqual(await c.call('mod_path', { gameId: 'rimworld', gamePath: game }), { mod_path: 'Mods' });
    assert.deepEqual(await c.call('mod_path', { gameId: 'kenshi', gamePath: game }), { mod_path: 'mods' });
  });

  it("an extension's own installer lays the files out (Kenshi: folder named after the .mod file)", async () => {
    const root = join(tmp, 'kenshi-archive');
    put(root, 'Wrapper/Cool Mod/Cool Mod.mod');
    put(root, 'Wrapper/Cool Mod/data/thing.dat');
    const r = await c.call('install', { gameId: 'kenshi', gamePath: join(tmp, 'game'), extracted: root });
    assert.equal(r.installer, 'kenshi-mod');
    assert.equal(r.mod_path, 'mods');
    for (const [src, dst] of copies(r)) assert.ok(dst.startsWith('Cool Mod'), `${src} -> ${dst}`);
    assert.ok(copies(r).some(([, d]) => d.endsWith('Cool Mod.mod')));
  });

  it('RimWorld: the About.xml folder is renamed to the mod name from About.xml', async () => {
    const root = join(tmp, 'rim-archive');
    put(root, 'MyMod/About/About.xml', '<ModMetaData><packageId>author.mymod</packageId></ModMetaData>');
    put(root, 'MyMod/Defs/a.xml');
    const r = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root });
    assert.equal(r.installer, 'rimworld-steam-mod');
    const dests = copies(r).map(([, d]) => d.replace(/\\/g, '/'));
    assert.ok(dests.includes('author_mymod/About/About.xml'), dests.join(','));
    assert.ok(dests.includes('author_mymod/Defs/a.xml'));
  });

  it('FOMOD: the installer picks the recommended option and the staged layout matches', async () => {
    const root = join(tmp, 'fomod-archive');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const r = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root });
    assert.equal(r.installer, 'fomod');
    const got = copies(r).map(([s, d]) => `${s.replace(/\\/g, '/')}=>${d.replace(/\\/g, '/')}`);
    assert.deepEqual(got, ['Core/core.esp=>core.esp', 'OptB/b.txt=>Data/variant.txt']);
    const choices = r.instructions.find((i) => i.type === 'attribute' && i.key === 'installerChoices');
    assert.equal(choices.value.options[0].groups[0].choices[0].name, 'B');
  });

  it('FOMOD: saved choices are replayed', async () => {
    const root = join(tmp, 'fomod-archive-2');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const choices = { type: 'fomod', options: [{ name: 'Options', groups: [{ name: 'Variant', choices: [{ name: 'A', idx: 0 }] }] }] };
    const r = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root, choices });
    assert.ok(copies(r).some(([s]) => s.replace(/\\/g, '/') === 'OptA/a.txt'), JSON.stringify(copies(r)));
  });

  it('FOMOD asked: the first page comes back as a prompt with its preselected options', async () => {
    const root = join(tmp, 'fomod-archive-ask');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const err = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root, interactive: true }).then(
      () => assert.fail('expected a prompt'),
      (e) => e,
    );
    assert.equal(err.code, -32014);
    assert.equal(err.data.installer, 'FOMOD');
    assert.equal(err.data.mod_name, 'Fixture Mod');
    assert.deepEqual(err.data.choices, []);
    const step = err.data.step;
    assert.equal(step.name, 'Options');
    assert.equal(step.groups.length, 1);
    assert.equal(step.groups[0].name, 'Variant');
    assert.equal(step.groups[0].kind, 'exactly_one');
    assert.deepEqual(
      step.groups[0].options.map((o) => [o.name, o.selected, o.state, o.description]),
      [
        ['A', false, 'optional', 'Variant A'],
        ['B', true, 'recommended', 'Variant B (recommended)'],
      ],
    );
  });

  it('FOMOD asked: an answered page is replayed and the install goes on', async () => {
    const root = join(tmp, 'fomod-archive-answer');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const answers = [{ step: '0', groups: [{ group: '0', options: ['0'] }] }];
    const r = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root, interactive: true, answers });
    const got = copies(r).map(([s, d]) => `${s.replace(/\\/g, '/')}=>${d.replace(/\\/g, '/')}`);
    assert.deepEqual(got, ['Core/core.esp=>core.esp', 'OptA/a.txt=>Data/variant.txt']);
    const choices = r.instructions.find((i) => i.type === 'attribute' && i.key === 'installerChoices');
    assert.equal(choices.value.options[0].groups[0].choices[0].name, 'A');
  });

  it('FOMOD asked again: saved choices preselect the page instead of answering it', async () => {
    const root = join(tmp, 'fomod-archive-reask');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const choices = { type: 'fomod', options: [{ name: 'Options', groups: [{ name: 'Variant', choices: [{ name: 'A', idx: 0 }] }] }] };
    const err = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root, interactive: true, choices }).then(
      () => assert.fail('expected a prompt'),
      (e) => e,
    );
    assert.equal(err.code, -32014);
    assert.deepEqual(err.data.step.groups[0].options.map((o) => [o.name, o.selected]), [['A', true], ['B', false]]);
  });

  it('FOMOD answered with an option the group refuses: the page is asked again', async () => {
    const root = join(tmp, 'fomod-archive-bad');
    cpSync(join(here, 'fixtures', 'fomod'), root, { recursive: true });
    const answers = [{ step: '0', groups: [{ group: '0', options: [] }] }];
    const err = await c.call('install', { gameId: 'rimworld', gamePath: join(tmp, 'game'), extracted: root, interactive: true, answers }).then(
      (r) => r,
      (e) => e,
    );
    // The installer either keeps its preselection (B) or stops on the page again; never A, never a hang.
    if (err instanceof Error) assert.equal(err.code, -32014);
    else assert.ok(!copies(err).some(([s]) => s.replace(/\\/g, '/') === 'OptA/a.txt'));
  });

  it('a game with no extension installer gets the default: files as they are', async () => {
    const root = join(tmp, 'plain-archive');
    put(root, 'Data/x.esp');
    put(root, 'readme.txt');
    const r = await c.call('install', { gameId: 'skyrimse', gamePath: join(tmp, 'game'), extracted: root });
    assert.ok(['fallback', 'fomod'].includes(r.installer), r.installer); // FOMOD's "basic" mode also takes plain trees
    // Skyrim SE's mods go into Data, so a leading Data folder is stripped (FOMOD basic mode does it)
    // and the game's mod path says where the rest lands.
    assert.equal(r.mod_path, 'Data');
    assert.deepEqual(copies(r).map(([, d]) => d.replace(/\\/g, '/')), r.installer === 'fomod' ? ['x.esp', 'readme.txt'] : ['Data/x.esp', 'readme.txt']);
  });

  it('refuses a game it does not know, with a plain message', async () => {
    await assert.rejects(c.call('mod_path', { gameId: 'no-such-game', gamePath: tmp }), /no support for the game/);
  });
});
