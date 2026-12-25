// Runs the built engine against a local mock Thunderstore. Needs the built engine and the
// upstream checkout it was built from (for its adm-zip and bundled ecosystem):
//   R2MODMAN_UPSTREAM_DIR=<checkout> R2MODMAN_ENGINE=<engine.cjs> node --test engine/test/
// Skips (does not fail) when they are not set, like the Steam UI mapper test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, symlinkSync, readdirSync, renameSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import readline from 'node:readline';

const upstream = process.env.R2MODMAN_UPSTREAM_DIR;
const engineFile = process.env.R2MODMAN_ENGINE;
const skip = !upstream || !engineFile || !existsSync(engineFile);

function makeZip(AdmZip, files) {
  const zip = new AdmZip();
  for (const [name, content] of Object.entries(files)) zip.addFile(name, Buffer.from(content));
  return zip.toBuffer();
}

async function withWorld(fn) {
  const AdmZip = createRequire(join(upstream, 'package.json'))('adm-zip');
  const ecosystem = readFileSync(join(upstream, 'src/assets/data/ecosystem.json'));
  const loaderName = 'denikson-BepInExPack_Valheim';
  const mkVersion = (full, ver, deps, downloads = 5) => ({
    name: full.split('-').slice(1).join('-'), full_name: `${full}-${ver}`, description: `${full} description`, icon: 'https://x/icon.png',
    version_number: ver, dependencies: deps, download_url: `${base}/package/download/${full.split('-')[0]}/${full.split('-').slice(1).join('-')}/${ver}/`,
    downloads, date_created: '2026-01-01T00:00:00Z', website_url: '', is_active: true, uuid4: `${full}-${ver}`, file_size: 10,
  });
  const pkg = (full, ver, deps) => ({
    name: full.split('-').slice(1).join('-'), full_name: full, owner: full.split('-')[0], package_url: `${base}/c/valheim/p/${full}/`,
    donation_link: null, date_created: '2026-01-01T00:00:00Z', date_updated: '2026-02-01T00:00:00Z', uuid4: full, rating_score: 1,
    is_pinned: false, is_deprecated: false, has_nsfw_content: false, categories: [], versions: [mkVersion(full, ver, deps)],
  });
  const downloads = new Map();
  let base = '';
  let packages = [];
  let astroPackages = [];
  downloads.set('denikson/BepInExPack_Valheim/5.4.2200', makeZip(AdmZip, {
    'manifest.json': '{"name":"BepInExPack_Valheim"}', 'icon.png': 'x', 'README.md': 'r',
    'BepInExPack_Valheim/winhttp.dll': 'doorstop', 'BepInExPack_Valheim/doorstop_config.ini': '[UnityDoorstop]',
    'BepInExPack_Valheim/BepInEx/core/BepInEx.Preloader.dll': 'preloader',
  }));
  downloads.set('Someone/CoolMod/1.2.0', makeZip(AdmZip, { 'manifest.json': '{"name":"CoolMod"}', 'icon.png': 'x', 'CoolMod.dll': 'plugin' }));
  downloads.set('Thunderstore/unreal_shimloader/1.1.7', makeZip(AdmZip, {
    'manifest.json': '{"name":"unreal_shimloader"}', 'icon.png': 'x', 'README.md': 'r', 'dwmapi.dll': 'shim',
    'UE4SS/ue4ss.dll': 'ue4ss', 'UE4SS/UE4SS-settings.ini': '[General]', 'UE4SS/Mods/mods.txt': 'x',
  }));
  downloads.set('atenfyr/MinimapMod/0.1.7', makeZip(AdmZip, { 'manifest.json': '{"name":"MinimapMod"}', 'icon.png': 'x', '000-MinimapMod_P.pak': 'pak' }));
  downloads.set('Someone/Lonely/1.0.0', makeZip(AdmZip, { 'manifest.json': '{"name":"Lonely"}', 'icon.png': 'x', 'Lonely.dll': 'plugin' }));
  downloads.set('Someone/Gravity/1.0.0', makeZip(AdmZip, { 'manifest.json': '{"name":"Gravity"}', 'icon.png': 'x', 'Mods/Gravity.dll': 'plugin' }));
  const requests = [];
  const uploads = [];
  const listing = { extraChunk: false, failExtra: false };
  const gameList = { text: ecosystem };
  const server = createServer((req, res) => {
    requests.push(req.url);
    const url = req.url.split('?')[0];
    if (url === '/api/experimental/legacyprofile/create/' && req.method === 'POST') {
      const parts = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        uploads.push(Buffer.concat(parts).toString('utf8'));
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ key: 'shared-code-1' }));
      });
      return;
    }
    if (url === '/api/experimental/schema/dev/latest/') { res.setHeader('content-type', 'application/json'); return res.end(gameList.text); }
    if (url === '/c/valheim/api/v1/package-listing-index/') { res.setHeader('content-type', 'application/gzip'); return res.end(gzipSync(JSON.stringify(listing.extraChunk ? [`${base}/chunk/1`, `${base}/chunk/extra`] : [`${base}/chunk/1`]))); }
    if (url === '/chunk/1') { return res.end(gzipSync(JSON.stringify(packages))); }
    if (url === '/chunk/extra') { if (listing.failExtra) { res.statusCode = 500; return res.end('down'); } return res.end(gzipSync(JSON.stringify([]))); }
    if (url === '/c/astroneer/api/v1/package-listing-index/') { res.setHeader('content-type', 'application/gzip'); return res.end(gzipSync(JSON.stringify([`${base}/chunk/2`]))); }
    if (url === '/c/boneworks/api/v1/package-listing-index/') { return res.end(gzipSync(JSON.stringify([`${base}/chunk/3`]))); }
    if (url === '/chunk/3') { return res.end(gzipSync(JSON.stringify([pkg('Someone-Gravity', '1.0.0', [])]))); }
    if (url === '/chunk/2') { return res.end(gzipSync(JSON.stringify(astroPackages))); }
    const m = /^\/package\/download\/([^/]+)\/([^/]+)\/([^/]+)\/$/.exec(url);
    if (m && downloads.has(`${m[1]}/${m[2]}/${m[3]}`)) { res.setHeader('content-type', 'application/zip'); return res.end(downloads.get(`${m[1]}/${m[2]}/${m[3]}`)); }
    res.statusCode = 404; res.end('nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  packages = [
    pkg(loaderName, '5.4.2200', []),
    pkg('Someone-CoolMod', '1.2.0', [`${loaderName}-5.4.2200`]),
    pkg('Someone-Lonely', '1.0.0', []),
    pkg('ebkr-r2modman', '1.0.0', []),
  ];
  astroPackages = [pkg('Thunderstore-unreal_shimloader', '1.1.7', []), pkg('atenfyr-MinimapMod', '0.1.7', [])];
  const work = mkdtempSync(join(tmpdir(), 'r2eng-'));
  const child = spawn(process.execPath, [engineFile], { env: { ...process.env, UNIFIED_LIBRARY_THUNDERSTORE_URL: base }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  const events = [];
  let next = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.event) return events.push(msg);
    const w = waiting.get(msg.id);
    waiting.delete(msg.id);
    msg.error ? w.reject(Object.assign(new Error(msg.error.message), { code: msg.error.code })) : w.resolve(msg.result);
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    waiting.set(id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
  try {
    await fn({ call, events, work, base, requests, uploads, loaderName, downloads, AdmZip, listing, gameList });
  } finally {
    child.stdin.end();
    await new Promise((r) => child.on('close', r));
    server.close();
  }
}

test('engine: one game or loader the engine cannot read does not hide the others', { skip }, async () => {
  await withWorld(async ({ call, events, work, gameList }) => {
    const list = JSON.parse(gameList.text);
    const [id, known] = Object.entries(list.games).find(([, game]) => game.r2modman?.[0].gameInstanceType === 'game');
    const newGame = (name, packageLoader) => ({
      ...known, label: name.toLowerCase().replace(/[^a-z0-9]/g, ''), r2modman: [{ ...known.r2modman[0], internalFolderName: name, packageLoader }],
    });
    list.games['readable-new-game'] = newGame('ReadableNewGame', 'bepinex');
    const withoutStores = (game) => ({ ...game, r2modman: [{ ...game.r2modman[0], distributions: 'everywhere' }] });
    list.games['unreadable-new-game'] = withoutStores(newGame('UnreadableNewGame', 'bepinex'));
    list.games[id] = withoutStores(known);
    list.modloaderPackages.push({ packageId: 'Someone-FutureLoader', rootFolder: 'x', loader: 7 });
    // r2modman itself leaves these out, and drops only the store it doesn't know.
    list.games['new-loader-game'] = newGame('NewLoaderGame', 'a-loader-from-the-future');
    list.modloaderPackages.push({ packageId: 'Someone-NewLoader', rootFolder: 'x', loader: 'a-loader-from-the-future' });
    const twoStores = newGame('NewStoreGame', 'bepinex');
    twoStores.r2modman[0].distributions = [{ platform: 'steam', identifier: '1' }, { platform: 'a-store-from-the-future' }];
    list.games['new-store-game'] = twoStores;
    gameList.text = JSON.stringify(list);

    await call('init', { root: join(work, 'root') });
    const before = (await call('known_games', {})).map((game) => game.id);
    assert.deepEqual(await call('refresh_schema', {}), { updated: true });

    const added = (await call('known_games', {})).map((game) => game.id).filter((name) => !before.includes(name));
    assert.deepEqual(added.sort(), ['NewStoreGame', 'ReadableNewGame']);
    const after = (await call('known_games', {})).map((game) => game.id);
    assert.ok(after.includes(known.r2modman[0].internalFolderName), 'our own entry stays when the new one cannot be read');
    const skipped = events.map((e) => e.params.message ?? '').filter((message) => message.includes('skipped'));
    assert.equal(skipped.length, 3);
    assert.ok(skipped.some((message) => message.includes('"unreadable-new-game"') && message.includes('distributions')), skipped.join('\n'));
    assert.ok(skipped.some((message) => message.includes('Someone-FutureLoader')));
  });
});

test('engine: games, browse, install, stage, launch args, enable, uninstall', { skip }, async () => {
  await withWorld(async ({ call, events, work, base, requests, loaderName }) => {
    const root = join(work, 'root');
    const scope = { community: 'Valheim', data_dir: join(work, 'profile-data') };
    const init = await call('init', { root });
    assert.ok(init.games > 100);
    const schema = await call('refresh_schema', {});
    assert.equal(schema.updated, true, JSON.stringify(schema));
    assert.ok(requests.includes('/api/experimental/schema/dev/latest/'));

    // Which games can be modded: by Steam id, by the exe in a folder, never a server or a stranger.
    const gameDir = join(work, 'Valheim');
    mkdirSync(gameDir);
    writeFileSync(join(gameDir, 'valheim.exe'), 'exe');
    const other = join(work, 'Other');
    mkdirSync(other);
    const games = await call('games', { games: [
      { key: { source: 'steam', game: '892970' }, title: 'Valheim', install_dir: join(work, 'gone'), steam_app_id: 892970 },
      { key: { source: 'itch', game: '7' }, title: 'Valheim copy', install_dir: gameDir },
      { key: { source: 'itch', game: '8' }, title: 'Something', install_dir: other },
    ] });
    assert.deepEqual(games.map((g) => [g.key.game, g.manager_game]), [['892970', 'Valheim'], ['7', 'Valheim']]);

    const refreshed = await call('refresh_packages', { community: 'Valheim' });
    assert.equal(refreshed.count, 3, 'the mod manager package is excluded');
    assert.equal((await call('refresh_packages', { community: 'Valheim' })).updated, false, 'unchanged index is not re-read');
    assert.ok(events.some((e) => e.event === 'packages.progress'));

    const page = await call('browse', { community: 'Valheim', query: 'cool', sort: 'popular', page: 0 });
    assert.deepEqual(page.items.map((i) => i.id), ['Someone-CoolMod']);
    assert.equal((await call('details', { community: 'Valheim', id: 'Someone-CoolMod' })).latest_version, '1.2.0');
    assert.ok((await call('browse_url', { community: 'Valheim' })).endsWith('/c/valheim/'));

    // Installing the mod brings its dependency, the loader.
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-CoolMod' } });
    const list = await call('list', scope);
    assert.deepEqual(list.map((m) => [m.id, m.version, m.enabled, m.dependency]).sort(), [
      ['Someone-CoolMod', '1.2.0', true, false], [loaderName, '5.4.2200', true, true],
    ]);
    assert.ok(events.some((e) => e.event === 'progress'));
    const profile = join(scope.data_dir, 'r2', 'profiles', 'profile');
    assert.ok(existsSync(join(profile, 'winhttp.dll')), 'loader files go to the profile root');
    assert.equal(list.find((m) => m.id === 'Someone-CoolMod').url, `${base}/c/valheim/p/Someone-CoolMod/`, 'each mod links to its page');
    assert.equal(list.find((m) => m.id === 'Someone-CoolMod').summary, 'Someone-CoolMod description', 'each mod carries its summary');
    assert.equal(list.find((m) => m.id === 'Someone-CoolMod').description, undefined);
    assert.ok(existsSync(join(profile, 'BepInEx', 'plugins', 'Someone-CoolMod', 'CoolMod.dll')));

    // Staging: only loader root files are headed for the game folder; plugins stay in the profile.
    const stagingDir = join(scope.data_dir, 'staging');
    const staged = await call('stage', { ...scope, staging_dir: stagingDir });
    assert.deepEqual(staged.files, ['doorstop_config.ini', 'winhttp.dll']);
    assert.equal(readFileSync(join(stagingDir, 'winhttp.dll'), 'utf8'), 'doorstop');

    // The launch arguments point at the profile, not at the game folder.
    const launch = await call('launch_args', scope);
    assert.ok(launch.args.some((a) => a.includes(join(profile, 'BepInEx', 'core', 'BepInEx.Preloader.dll'))), JSON.stringify(launch));

    await call('set_enabled', { ...scope, id: 'Someone-CoolMod', enabled: false });
    assert.equal((await call('list', scope)).find((m) => m.id === 'Someone-CoolMod').enabled, false);
    await call('set_enabled', { ...scope, id: 'Someone-CoolMod', enabled: true });
    await call('uninstall', { ...scope, id: 'Someone-CoolMod' });
    assert.deepEqual((await call('list', scope)).map((m) => m.id), [loaderName]);
    assert.ok(!existsSync(join(profile, 'BepInEx', 'plugins', 'Someone-CoolMod')));
    assert.deepEqual(await call('check_updates', scope), []);
  });
});

test('engine: exports a profile to an r2z file and to a code', { skip }, async () => {
  await withWorld(async ({ call, work, uploads, AdmZip }) => {
    await call('init', { root: join(work, 'root') });
    const scope = { community: 'Valheim', data_dir: join(work, 'exporting') };
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-CoolMod' } });

    const { file } = await call('export_profile', { ...scope, name: 'My profile', format: 'file' });
    assert.ok(file.endsWith('.r2z') && existsSync(file));
    const exported = new AdmZip(file).getEntry('export.r2x').getData().toString('utf8');
    assert.match(exported, /profileName: My profile/);
    assert.match(exported, /Someone-CoolMod/);

    const { code } = await call('export_profile', { ...scope, name: 'My profile', format: 'code' });
    assert.equal(code, 'shared-code-1');
    assert.equal(uploads.length, 1);
    const header = '#r2modman\n';
    assert.ok(uploads[0].startsWith(header));
    const uploaded = new AdmZip(Buffer.from(uploads[0].slice(header.length), 'base64'));
    assert.ok(uploaded.getEntry('export.r2x'));
  });
});

test('engine: reorders the profile mod list', { skip }, async () => {
  await withWorld(async ({ call, work, loaderName }) => {
    await call('init', { root: join(work, 'root') });
    const scope = { community: 'Valheim', data_dir: join(work, 'ordering') };
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-CoolMod' } });
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-Lonely' } });
    const before = await call('load_order', scope);
    assert.deepEqual([...before].sort(), ['Someone-CoolMod', 'Someone-Lonely', loaderName].sort());
    const reversed = [...before].reverse();
    await call('set_load_order', { ...scope, order: reversed });
    assert.deepEqual(await call('load_order', scope), reversed);
    assert.deepEqual((await call('list', scope)).map((m) => m.id), reversed);
    await call('set_load_order', { ...scope, order: ['Someone-Lonely'] });
    assert.equal((await call('load_order', scope))[0], 'Someone-Lonely', 'ids left out keep their order after the given ones');
  });
});

test('engine: a mod that does not list the loader still gets it', { skip }, async () => {
  await withWorld(async ({ call, work, loaderName }) => {
    await call('init', { root: join(work, 'root') });
    const scope = { community: 'Valheim', data_dir: join(work, 'lonely') };
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-Lonely' } });
    const list = await call('list', scope);
    assert.deepEqual(list.map((m) => [m.id, m.dependency]).sort(), [['Someone-Lonely', false], [loaderName, true]]);
    const staged = await call('stage', { ...scope, staging_dir: join(work, 'lonely-staging') });
    assert.deepEqual(staged.files, ['doorstop_config.ini', 'winhttp.dll']);
    await call('install', { ...scope, source: { type: 'listing', id: 'Someone-CoolMod' } });
    assert.equal((await call('list', scope)).filter((m) => m.id === loaderName).length, 1);
  });
});

test('engine: two profiles of a game share one download cache', { skip }, async () => {
  await withWorld(async ({ call, work, requests, loaderName }) => {
    await call('init', { root: join(work, 'root') });
    const first = { community: 'Valheim', data_dir: join(work, 'first') };
    const second = { community: 'Valheim', data_dir: join(work, 'second') };
    const downloadsOf = () => requests.filter((r) => r.startsWith('/package/download/')).length;
    await call('install', { ...first, source: { type: 'listing', id: 'Someone-CoolMod' } });
    assert.equal(downloadsOf(), 2);
    await call('install', { ...second, source: { type: 'listing', id: 'Someone-CoolMod' } });
    assert.equal(downloadsOf(), 2, 'the second profile reuses the cached archives');
    assert.deepEqual((await call('list', second)).map((m) => m.id).sort(), ['Someone-CoolMod', loaderName]);
    assert.ok(lstatSync(join(second.data_dir, 'r2', 'cache')).isSymbolicLink());
    assert.ok(existsSync(join(second.data_dir, 'r2', 'profiles', 'profile', 'BepInEx', 'plugins', 'Someone-CoolMod', 'CoolMod.dll')));

    await call('uninstall', { ...first, id: 'Someone-CoolMod' });
    assert.ok(existsSync(join(second.data_dir, 'r2', 'cache', 'Someone-CoolMod', '1.2.0', 'manifest.json')), 'removing a mod from one profile keeps the cached archive');
    assert.ok(existsSync(join(work, 'root', 'mod-cache', 'Valheim', 'cache', 'Someone-CoolMod', '1.2.0', 'manifest.json')));
  });
});

test('engine: per-profile caches from an older build are merged into the shared one', { skip }, async () => {
  await withWorld(async ({ call, work, requests }) => {
    await call('init', { root: join(work, 'root') });
    const scope = (name) => ({ community: 'Valheim', data_dir: join(work, name) });
    const seed = (name, files) => {
      for (const [path, content] of Object.entries(files)) {
        const file = join(work, name, 'r2', 'cache', path);
        mkdirSync(join(file, '..'), { recursive: true });
        writeFileSync(file, content);
      }
    };
    seed('old-a', { 'Someone-CoolMod/1.2.0/manifest.json': 'from-a', 'Someone-CoolMod/1.2.0/CoolMod.dll': 'dll-a', 'Only-A/1.0.0/manifest.json': 'a', '_state/online/x': 'a' });
    seed('old-b', { 'Someone-CoolMod/1.2.0/manifest.json': 'from-b', 'Only-B/2.0.0/manifest.json': 'b', 'Someone-CoolMod/1.1.0/manifest.json': 'old' });
    await call('list', scope('old-a'));
    await call('list', scope('old-b'));
    const shared = join(work, 'root', 'mod-cache', 'Valheim', 'cache');
    assert.deepEqual(readdirSync(shared).sort(), ['Only-A', 'Only-B', 'Someone-CoolMod', '_state']);
    assert.deepEqual(readdirSync(join(shared, 'Someone-CoolMod')).sort(), ['1.1.0', '1.2.0']);
    assert.equal(readFileSync(join(shared, 'Someone-CoolMod', '1.2.0', 'manifest.json'), 'utf8'), 'from-a', 'one copy of a package version is kept');
    assert.ok(lstatSync(join(work, 'old-a', 'r2', 'cache')).isSymbolicLink());
    assert.ok(lstatSync(join(work, 'old-b', 'r2', 'cache')).isSymbolicLink());
    await call('install', { ...scope('old-a'), source: { type: 'listing', id: 'Someone-CoolMod' } });
    assert.deepEqual(requests.filter((r) => r.includes('CoolMod')), [], 'the migrated archive is not downloaded again');
  });
});

test('engine: a shimloader game stages the loader into the game Binaries folder', { skip }, async () => {
  await withWorld(async ({ call, work }) => {
    await call('init', { root: join(work, 'root') });
    const scope = { community: 'Astroneer', data_dir: join(work, 'astro') };
    await call('install', { ...scope, source: { type: 'listing', id: 'atenfyr-MinimapMod' } });
    assert.deepEqual((await call('list', scope)).map((m) => [m.id, m.dependency]).sort(), [['Thunderstore-unreal_shimloader', true], ['atenfyr-MinimapMod', false]]);
    const staged = await call('stage', { ...scope, staging_dir: join(work, 'astro-staging') });
    assert.deepEqual(staged.files, ['Astro/Binaries/Win64/UE4SS-settings.ini', 'Astro/Binaries/Win64/dwmapi.dll', 'Astro/Binaries/Win64/ue4ss.dll']);
    const launch = await call('launch_args', scope);
    assert.ok(launch.args.includes('--pak-dir'), JSON.stringify(launch));
  });
});

test('engine: a zip that tries to leave the cache is refused', { skip }, async () => {
  await withWorld(async ({ call, work }) => {
    await call('init', { root: join(work, 'root') });
    const AdmZip = createRequire(join(upstream, 'package.json'))('adm-zip');
    const zip = new AdmZip();
    zip.addFile('placeholder.txt', Buffer.from('x'));
    zip.getEntries()[0].entryName = '../../../../escape.txt'; // addFile would clean the name; a hand-made zip need not
    const file = join(work, 'evil.zip');
    zip.writeZip(file);
    await assert.rejects(call('install', { community: 'Valheim', data_dir: join(work, 'd'), source: { type: 'local', path: file } }), /leaves the target folder/);
    assert.ok(!existsSync(join(work, 'escape.txt')));
    assert.ok(!existsSync(join(work, 'd', 'escape.txt')));
  });
});

test('engine: a mod whose unpacking was cut off is downloaded again, not reused half-written', { skip }, async () => {
  await withWorld(async ({ call, work, downloads, AdmZip }) => {
    await call('init', { root: join(work, 'root') });
    const scope = { community: 'Valheim', data_dir: join(work, 'cut') };
    const source = { type: 'listing', id: 'Someone-Lonely' };
    const good = downloads.get('Someone/Lonely/1.0.0');
    const cut = new AdmZip();
    cut.addFile('manifest.json', Buffer.from('{"name":"Lonely"}'));
    cut.addFile('placeholder.txt', Buffer.from('x'));
    cut.getEntries()[1].entryName = '../../../escape.txt'; // a refused entry after manifest.json stops the unpacking halfway
    downloads.set('Someone/Lonely/1.0.0', cut.toBuffer());
    await assert.rejects(call('install', { ...scope, source }));

    downloads.set('Someone/Lonely/1.0.0', good);
    await call('install', { ...scope, source });
    const plugin = join(scope.data_dir, 'r2', 'profiles', 'profile', 'BepInEx', 'plugins', 'Someone-Lonely', 'Lonely.dll');
    assert.ok(existsSync(plugin), 'the second install unpacked the whole mod');
  });
});

test('engine: a package list cut off by a failed chunk is not taken as loaded', { skip }, async () => {
  await withWorld(async ({ call, work, listing }) => {
    await call('init', { root: join(work, 'root') });
    listing.extraChunk = true;
    listing.failExtra = true;
    await assert.rejects(call('refresh_packages', { community: 'Valheim' }));
    listing.failExtra = false;
    const page = await call('browse', { community: 'Valheim', query: 'cool', sort: 'popular', page: 0 });
    assert.deepEqual(page.items.map((i) => i.id), ['Someone-CoolMod'], 'browse loads the whole list again');
    assert.equal((await call('refresh_packages', { community: 'Valheim' })).updated, false, 'the complete list was recorded');
  });
});

test('engine: the 342 MB list of an older version is dropped and the new compact one is what stays on disk', { skip }, async () => {
  await withWorld(async ({ call, work, requests }) => {
    const packages = join(work, 'root', 'packages');
    mkdirSync(packages, { recursive: true });
    const legacy = join(packages, 'Valheim.json');
    writeFileSync(legacy, JSON.stringify({ packages: [], indexHash: 'old' }));
    await call('init', { root: join(work, 'root') });
    const page = await call('browse', { community: 'Valheim', query: 'cool', sort: 'popular', page: 0 });
    assert.deepEqual(page.items.map((i) => i.id), ['Someone-CoolMod']);
    assert.ok(!existsSync(legacy), 'the old file is deleted');
    for (let i = 0; i < 100 && readdirSync(packages).length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(readdirSync(packages).sort(), ['Valheim.index.gz', 'Valheim.versions.gz']);
    const chunkRequests = () => requests.filter((u) => u === '/chunk/1').length;
    assert.equal(chunkRequests(), 1);
    await call('browse', { community: 'Valheim', sort: 'name', page: 0 });
    assert.equal(chunkRequests(), 1, 'a second browse reads nothing from the network');
  });
});

test('engine: unknown requests and games fail with a code, not a crash', { skip }, async () => {
  await withWorld(async ({ call, work }) => {
    await assert.rejects(call('nope', {}), (e) => e.code === -32601);
    await call('init', { root: join(work, 'root') });
    await assert.rejects(call('list', { community: 'NoSuchGame', data_dir: work }), (e) => e.code === -32003);
  });
});

test('engine: a profile made in one folder works in another once its state is moved', { skip }, async () => {
  await withWorld(async ({ call, work }) => {
    const filesNaming = (dir, text) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return filesNaming(path, text);
      return entry.isFile() && readFileSync(path, 'utf8').includes(text) ? [entry.name] : [];
    });
    await call('init', { root: join(work, 'root') });
    const community = (await call('known_games')).find((game) => /^boneworks$/i.test(game.id)).id;
    const made = { community, data_dir: join(work, 'made-here in a folder whose name is long enough to be folded', 'trial') };
    const used = { community, data_dir: join(work, 'used here') };
    await call('install', { ...made, source: { type: 'listing', id: 'Someone-Gravity' } });
    const r2 = (scope) => join(scope.data_dir, 'r2');
    assert.ok(filesNaming(r2(made), 'made-here').length > 0, 'the state holds full paths');
    await call('move_state', { ...made, from: r2(made), to: r2(used) });
    assert.deepEqual(filesNaming(r2(made), 'made-here'), []);

    mkdirSync(used.data_dir, { recursive: true });
    renameSync(r2(made), r2(used));
    const installed = () => filesNaming(r2(used), 'plugin');
    assert.deepEqual(installed(), ['Gravity.dll']);
    await call('set_enabled', { ...used, id: 'Someone-Gravity', enabled: false });
    assert.deepEqual(installed(), []);
    await call('set_enabled', { ...used, id: 'Someone-Gravity', enabled: true });
    assert.deepEqual(installed(), ['Gravity.dll']);
  });
});
