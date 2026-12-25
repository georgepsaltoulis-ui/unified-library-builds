import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { Community, PackageBuild } = await import('../src/packageCache.ts');

const ICONS = 'https://cdn.example/icons/';
const DOWNLOADS = 'https://store.example/package/download/';
const LOADER_DEPENDENCIES = Array.from({ length: 12 }, (_, i) => `Owner${i}-Dependency${i}-1.${i}.0`);

function rawPackage(n, versionCount) {
  const owner = `Owner${n % 40}`;
  const name = `Mod_${n}`;
  const full = `${owner}-${name}`;
  const versions = [];
  for (let i = versionCount; i >= 1; i--) {
    const number = `1.${i}.0`;
    versions.push({
      name,
      full_name: `${full}-${number}`,
      description: `Description of ${name}, long enough to be worth keeping once ${n % 7}`,
      icon: `${ICONS}${full}-${number}.png`,
      version_number: number,
      dependencies: LOADER_DEPENDENCIES.map((d) => d.replace('1.', `${i}.`)),
      download_url: `${DOWNLOADS}${owner}/${name}/${number}/`,
      downloads: n * 10 + i,
      date_created: `2026-01-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
      website_url: `https://example.com/${full}`,
      is_active: true,
      uuid4: `${full}-${number}-uuid`,
      file_size: 1000 + i,
    });
  }
  return {
    name,
    full_name: full,
    owner,
    package_url: `https://store.example/c/game/p/${owner}/${name}/`,
    donation_link: null,
    date_created: `2025-0${(n % 9) + 1}-01T00:00:00Z`,
    date_updated: `2026-0${(n % 9) + 1}-15T00:00:00Z`,
    uuid4: `${full}-uuid`,
    rating_score: n % 5,
    is_pinned: false,
    is_deprecated: n % 11 === 0,
    has_nsfw_content: false,
    categories: ['Mods'],
    versions,
  };
}

async function world(count, versionCount) {
  const dir = mkdtempSync(join(tmpdir(), 'r2cache-'));
  const raw = Array.from({ length: count }, (_, n) => rawPackage(n, versionCount));
  const files = [join(dir, 'Game.index.gz'), join(dir, 'Game.versions.gz')];
  const build = new PackageBuild();
  build.add(raw);
  const c = new Community('Game', ...files);
  c.replace(build, 'hash-1');
  await c.persist();
  return { dir, raw, files, reopen: () => Community.load('Game', ...files) };
}

function reference(raw, order, query) {
  const downloads = (p) => p.versions.reduce((n, v) => n + v.downloads, 0);
  const by = {
    popular: (a, b) => downloads(b) - downloads(a),
    updated: (a, b) => Date.parse(b.date_updated) - Date.parse(a.date_updated),
    newest: (a, b) => Date.parse(b.date_created) - Date.parse(a.date_created),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  let all = raw.filter((p) => p.versions.length > 0 && !p.is_deprecated);
  const q = query.trim().toLowerCase();
  if (q) all = all.filter((p) => `${p.full_name} ${p.versions[0].description}`.toLowerCase().includes(q));
  return all.sort(by[order]).map((p) => p.full_name);
}

test('the saved list is a fraction of the raw package list', async () => {
  const { raw, files } = await world(400, 12);
  const rawBytes = Buffer.byteLength(JSON.stringify({ packages: raw }));
  const saved = files.reduce((n, f) => n + statSync(f).size, 0);
  console.log(`raw ${rawBytes} bytes, saved ${saved} bytes`);
  assert.ok(saved * 10 < rawBytes, `saved ${saved} of ${rawBytes}`);
});

test('browse matches the plain sort and filter for every order and query, page by page', async () => {
  const { raw, reopen } = await world(300, 5);
  const c = reopen();
  for (const order of ['popular', 'updated', 'newest', 'name']) {
    for (const query of ['', 'mod_1', '  DESCRIPTION of mod_2 ', 'nothing matches this']) {
      const want = reference(raw, order, query);
      const first = c.browse(order, query, 0, 30);
      assert.equal(first.total, want.length);
      assert.deepEqual(first.items.map((s) => s.full_name), want.slice(0, 30), `${order} / ${query}`);
      assert.deepEqual(c.browse(order, query, 30, 30).items.map((s) => s.full_name), want.slice(30, 60));
    }
  }
  assert.deepEqual(c.browse('no-such-order', '', 0, 5).items.map((s) => s.full_name), reference(raw, 'popular', '').slice(0, 5));
});

test('browsing and looking up the latest version never read the versions file', async () => {
  const { files, reopen } = await world(50, 6);
  rmSync(files[1]);
  writeFileSync(files[1], 'not gzip at all');
  const c = reopen();
  assert.equal(c.size, 50);
  assert.equal(c.browse('popular', '', 0, 30).items.length, 30);
  assert.equal(c.find('Owner1-Mod_1').latest_version_number, '1.6.0');
  assert.equal(c.versionsLoaded(), false);
});

test('a chosen version comes back with what installing needs', async () => {
  const { raw, reopen } = await world(40, 6);
  const c = reopen();
  const want = raw[7];
  const got = c.expanded(want.full_name);
  assert.equal(got.versions.length, want.versions.length);
  want.versions.forEach((v, i) => {
    const g = got.versions[i];
    for (const key of ['name', 'full_name', 'version_number', 'description', 'icon', 'download_url', 'downloads', 'file_size', 'date_created', 'dependencies']) {
      assert.deepEqual(g[key], v[key], `${v.full_name} ${key}`);
    }
  });
  assert.equal(got.owner, want.owner);
  assert.equal(got.package_url, want.package_url);
  assert.equal(got.community, 'Game');
});

test('the catalog carries each version with its date', async () => {
  const { raw, reopen } = await world(20, 4);
  const c = reopen();
  const byId = new Map(c.catalog().map((e) => [e.id, e]));
  for (const p of raw) {
    const e = byId.get(p.full_name);
    assert.deepEqual(e.versions, p.versions.map((v) => v.version_number));
    assert.deepEqual(e.dates, p.versions.map((v) => Date.parse(v.date_created) / 1000));
  }
  const bare = new PackageBuild();
  bare.add([{ ...raw[0], full_name: 'Solo-Mod', versions: [{ ...raw[0].versions[0], date_created: 'not a date' }] }]);
  const lone = new Community('Game', join(mkdtempSync(join(tmpdir(), 'r2cache-')), 'i.gz'), 'v.gz');
  lone.replace(bare, 'hash-2');
  const [entry] = lone.catalog();
  assert.equal(entry.dates, undefined);
});

test('a version whose icon, link or names do not follow the usual pattern keeps its own', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r2cache-'));
  const odd = rawPackage(3, 2);
  odd.versions[0].icon = 'https://elsewhere.example/icon.png';
  odd.versions[0].download_url = 'https://elsewhere.example/get/1';
  odd.versions[1].full_name = 'Renamed-Other-1.1.0';
  odd.versions[1].name = 'Other';
  const build = new PackageBuild();
  build.add([rawPackage(1, 2), odd]);
  const files = [join(dir, 'G.index.gz'), join(dir, 'G.versions.gz')];
  const c = new Community('G', ...files);
  c.replace(build, 'h');
  await c.persist();
  const got = Community.load('G', ...files).expanded(odd.full_name).versions;
  assert.equal(got[0].icon, 'https://elsewhere.example/icon.png');
  assert.equal(got[0].download_url, 'https://elsewhere.example/get/1');
  assert.equal(got[1].full_name, 'Renamed-Other-1.1.0');
  assert.equal(got[1].name, 'Other');
});

test('a package seen twice keeps the later record, a package with no versions is not browsable', async () => {
  const build = new PackageBuild();
  const empty = rawPackage(2, 0);
  const again = rawPackage(1, 3);
  build.add([rawPackage(1, 1), empty]);
  build.add([again]);
  assert.equal(build.size, 2);
  const dir = mkdtempSync(join(tmpdir(), 'r2cache-'));
  const files = [join(dir, 'G.index.gz'), join(dir, 'G.versions.gz')];
  const c = new Community('G', ...files);
  c.replace(build, 'h');
  assert.equal(c.find(again.full_name).latest_version_number, '1.3.0');
  assert.deepEqual(c.browse('popular', '', 0, 30).items.map((s) => s.full_name), [again.full_name]);
});

test('files in the old format, or with the versions file missing, load as an empty list to download again', async () => {
  const { files, reopen } = await world(10, 2);
  rmSync(files[1]);
  const c = reopen();
  assert.equal(c.size, 0);
  assert.equal(c.indexHash, undefined);
  const legacy = Community.load('G', join(mkdtempSync(join(tmpdir(), 'r2cache-')), 'none.gz'), files[1]);
  assert.equal(legacy.size, 0);
});

test('persisting leaves no temporary files and the hash survives a reload', async () => {
  const { dir, reopen } = await world(10, 2);
  assert.deepEqual(readdirSync(dir).sort(), ['Game.index.gz', 'Game.versions.gz']);
  const c = reopen();
  assert.equal(c.indexHash, 'hash-1');
  assert.ok(c.updated instanceof Date);
});

test('benchmark: the first and the second browse of a large list', async () => {
  const { reopen } = await world(6000, 12);
  const t0 = performance.now();
  const c = reopen();
  const first = c.browse('popular', '', 0, 30);
  const t1 = performance.now();
  const second = c.browse('popular', 'mod_5', 0, 30);
  const t2 = performance.now();
  console.log(`load+first browse ${(t1 - t0).toFixed(0)} ms, second browse ${(t2 - t1).toFixed(0)} ms`);
  assert.equal(first.items.length, 30);
  assert.ok(second.items.length > 0);
  assert.ok(t2 - t1 < t1 - t0);
});
