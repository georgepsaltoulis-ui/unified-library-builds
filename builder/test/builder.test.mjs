import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { ENGINE_NAMES, compareVersions, isCommit, pinOf, versionOfTag } from '../engines.mjs';
import { requireEveryGame } from '../games.mjs';
import { GitHub } from '../github.mjs';
import { choose, commitsOfTags } from '../look.mjs';
import { sha256 } from '../pack.mjs';
import { publish, remember, withNewCommits } from '../publish.mjs';
import { asCodeBlock, failuresIn, report } from '../report.mjs';
import { repeatableZip } from '../zip.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const NOW = Date.parse('2027-01-20T00:00:00Z');
const daysAgo = (days) => new Date(NOW - days * 86_400_000).toISOString();
const release = (tag, days, more = {}) => ({ tag_name: tag, draft: false, prerelease: false, published_at: daysAgo(days), ...more });
const pin = { version: '1.0.0', commit: A };
const look = (more) =>
  choose({ name: 'some', pin, releases: [], commits: {}, recorded: {}, publishedVersion: undefined, now: NOW, ...more });

test('versions and commits are checked, not trusted', () => {
  assert.equal(versionOfTag('v2.12.0'), '2.12.0');
  for (const tag of ['v2.12.0-beta.1', '1', '$(calc)', '1.0.0\nx=1', '../1.0', undefined]) assert.equal(versionOfTag(tag), undefined);
  assert.ok(compareVersions('1.10', '1.9.9') > 0);
  assert.equal(compareVersions('1.0', '1.0.0'), 0);
  assert.ok(!isCommit('abc'));
  for (const name of ENGINE_NAMES) {
    assert.ok(pinOf(name).version && isCommit(pinOf(name).commit), name);
    assert.equal(typeof pinOf(name).engine_api, 'number');
  }
});

test('an annotated tag counts as the commit it points at', () => {
  assert.deepEqual(commitsOfTags(`${A}\trefs/tags/v1\n${B}\trefs/tags/v1^{}\n${A}\trefs/tags/v2\n`), { v1: B, v2: A });
});

test('only a stable release that is 7 days old is built', () => {
  const releases = [release('v1.3.0', 6.9), release('v1.2.0', 7), release('v1.2.1-beta', 30), release('v1.4.0', 30, { prerelease: true }), release('v0.9.0', 90)];
  const commits = { 'v1.3.0': B, 'v1.2.0': B, 'v1.4.0': B, 'v0.9.0': B };
  const found = look({ releases, commits });
  assert.equal(found.build.version, '1.2.0');
  assert.deepEqual(found.seen, { '1.3.0': B, '1.2.0': B }, 'a commit is remembered before the release is old enough');
  assert.equal(look({ releases, commits, publishedVersion: '1.2.0' }).build, undefined);
  assert.equal(look({ releases, commits, publishedVersion: '1.0.0' }).build.version, '1.2.0');
});

test('a tag that moved is refused, and an older good version is still built', () => {
  const releases = [release('v1.2.0', 9), release('v1.1.0', 20)];
  const commits = { 'v1.2.0': B, 'v1.1.0': B };
  const { build, seen, problems } = look({ releases, commits, recorded: { '1.2.0': A } });
  assert.equal(build.version, '1.1.0');
  assert.deepEqual(problems.map((each) => each.version), ['1.2.0']);
  assert.ok(!('1.2.0' in seen));
  assert.deepEqual(look({ releases: [release('v1.0.0', 99)], commits: { 'v1.0.0': B } }).problems.length, 1, 'the pin is remembered too');
  assert.deepEqual(withNewCommits({ some: { '1.2.0': A } }, { some: { '1.2.0': B, '1.3.0': B } }), { some: { '1.2.0': A, '1.3.0': B } });
});

test('a missing game or an add-on that does not load stops a version', () => {
  requireEveryGame(['a'], { games: ['a', 'b'], failed: [] });
  assert.throws(() => requireEveryGame(['a', 'c'], { games: ['a', 'b'], failed: [] }), /does not: c$/);
  assert.throws(() => requireEveryGame(['a'], { games: ['a'], failed: [{ folder: 'game-x' }] }), /game-x/);
});

test('the archive is the same every time and other programs can read it', () => {
  const files = [
    { name: 'b/two.txt', content: Buffer.from('two') },
    { name: 'a.txt', content: Buffer.alloc(0) },
  ];
  const archive = repeatableZip(files);
  assert.deepEqual(repeatableZip([...files].reverse()), archive);
  const folder = mkdtempSync(join(tmpdir(), 'zip-test-'));
  try {
    writeFileSync(join(folder, 'x.zip'), archive);
    const python = 'import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print([(i.filename,i.file_size) for i in z.infolist()])';
    const program = process.platform === 'win32' ? 'python' : 'python3';
    const { stdout, stderr } = spawnSync(program, ['-I', '-c', python, join(folder, 'x.zip')], { encoding: 'utf8' });
    assert.equal(stdout.trim(), "[('a.txt', 0), ('b/two.txt', 3)]", stderr);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a log cannot leave its code block', () => {
  const block = asCodeBlock('start\u001b[31m red\u0007\n```\n@someone ![x](https://x)\n`````\n\u202eend');
  const lines = block.split('\n');
  assert.equal(lines[0], '``````text');
  assert.equal(lines.at(-1), '``````');
  assert.ok(!/[\u001b\u0007\u202e]/.test(block));
  assert.ok(lines.slice(1, -1).every((line) => !line.startsWith('``````')));
  assert.ok(asCodeBlock('x'.repeat(1e6)).length < 21_000);
});

async function withFakeGitHub(use) {
  const state = { releases: [], assets: new Map(), issues: [], files: new Map(), next: 1, log: [] };
  const server = createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const content = Buffer.concat(parts);
    const url = new URL(request.url, 'http://x');
    const path = url.pathname.replace('/repos/me/builds', '');
    const step = `${request.method} ${path}`;
    state.log.push(step);
    const send = (status, body) => { response.statusCode = status; response.end(body === undefined ? '' : Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    const body = () => JSON.parse(content.toString());
    let m;
    if (state.failOn && step.startsWith(state.failOn)) { state.failOn = undefined; return send(500, 'down'); }
    if ((m = /^GET \/releases\/tags\/(.+)$/.exec(step))) {
      const found = state.releases.find((each) => each.tag_name === m[1] && !each.draft);
      return found ? send(200, found) : send(404, {});
    }
    if (step === 'GET /releases') return send(200, state.releases);
    if (step === 'POST /releases') {
      const id = state.next++;
      const made = { id, assets: [], upload_url: `http://${request.headers.host}/upload/${id}{?name,label}`, ...body() };
      state.releases.push(made);
      return send(201, made);
    }
    if ((m = /^(PATCH|DELETE) \/releases\/(\d+)$/.exec(step))) {
      const i = state.releases.findIndex((each) => each.id === Number(m[2]));
      if (m[1] === 'DELETE') { state.releases.splice(i, 1); return send(204); }
      Object.assign(state.releases[i], body());
      return send(200, state.releases[i]);
    }
    if ((m = /^POST \/upload\/(\d+)$/.exec(step))) {
      const id = state.next++;
      state.releases.find((each) => each.id === Number(m[1])).assets.push({ id, name: url.searchParams.get('name') });
      state.assets.set(id, content);
      return send(201, {});
    }
    if ((m = /^(GET|DELETE) \/releases\/assets\/(\d+)$/.exec(step))) {
      const id = Number(m[2]);
      if (m[1] === 'GET') return send(200, state.assets.get(id));
      for (const each of state.releases) each.assets = each.assets.filter((asset) => asset.id !== id);
      return send(204);
    }
    if ((m = /^(GET|PUT) \/contents\/(.+)$/.exec(step))) {
      if (m[1] === 'GET') return send(200, { sha: 'old', content: state.files.get(m[2]) });
      state.files.set(m[2], body().content);
      return send(200, {});
    }
    if (step === 'GET /issues') return send(200, state.issues);
    if (step === 'POST /issues') { state.issues.push(body()); return send(201, {}); }
    send(400, step);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const github = new GitHub({ repository: 'me/builds', token: 'made-up', api: `http://127.0.0.1:${server.address().port}` });
  try {
    await use(github, state);
  } finally {
    server.close();
  }
}

const build = (version) => ({ name: 'r2modman', version, commit: B, publishedAt: daysAgo(8) });
const indexIn = (state, tag) => {
  const asset = state.releases.find((each) => each.tag_name === tag)?.assets.find((each) => each.name === 'engine.json');
  return asset && JSON.parse(state.assets.get(asset.id));
};

test('an engine gets its own release and the index points at the newest', async () => {
  await withFakeGitHub(async (github, state) => {
    const archive = Buffer.from('engine one');
    await publish(github, build('3.2.23'), archive, A);
    assert.deepEqual(state.releases.map((each) => each.tag_name).sort(), ['engine-r2modman', 'engine-r2modman-3.2.23']);
    assert.ok(state.releases.every((each) => each.prerelease && each.make_latest === 'false' && !each.draft && each.target_commitish === A));
    assert.deepEqual(indexIn(state, 'engine-r2modman'), {
      version: '3.2.23', commit: B, published_at: daysAgo(8), engine_api: pinOf('r2modman').engine_api,
      file: 'r2modman-engine-3.2.23.zip', size: archive.length, sha256: sha256(archive),
    });
    const { body } = state.releases.find((each) => each.tag_name === 'engine-r2modman-3.2.23');
    assert.match(body, new RegExp(`/blob/${A}/engines/r2modman/README\\.md`));

    await publish(github, build('3.2.24'), Buffer.from('engine two'), A);
    await publish(github, build('3.2.23'), Buffer.from('another file'), A);
    assert.equal(indexIn(state, 'engine-r2modman').version, '3.2.24', 'the index never goes back');
    assert.equal(indexIn(state, 'engine-r2modman-3.2.23').sha256, sha256(archive), 'a published engine is never replaced');
  });
});

test('publishing that was cut off is finished the next day', async () => {
  for (const failOn of ['POST /upload', 'PATCH /releases', 'POST /releases']) {
    await withFakeGitHub(async (github, state) => {
      state.failOn = failOn;
      await assert.rejects(publish(github, build('3.2.23'), Buffer.from('engine'), A));
      assert.equal(indexIn(state, 'engine-r2modman'), undefined, 'the index is written last');
      await publish(github, build('3.2.23'), Buffer.from('engine'), A);
      assert.equal(state.releases.length, 2, 'no draft is left behind');
      assert.equal(indexIn(state, 'engine-r2modman').version, '3.2.23');
    });
  }
});

test('commits are remembered once', async () => {
  await withFakeGitHub(async (github, state) => {
    const path = 'records/upstream-commits.json';
    state.files.set(path, Buffer.from('{}').toString('base64'));
    await remember(github, { r2modman: { '3.2.23': B } });
    await remember(github, { r2modman: { '3.2.23': A } });
    assert.deepEqual(JSON.parse(Buffer.from(state.files.get(path), 'base64')), { r2modman: { '3.2.23': B } });
    assert.equal(state.log.filter((step) => step.startsWith('PUT')).length, 1);
  });
});

test('a version that failed gets one issue, also when it was closed', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'report-test-'));
  try {
    mkdirSync(join(folder, 'log-vortex'));
    writeFileSync(join(folder, 'log-vortex', 'build.log'), 'it broke');
    mkdirSync(join(folder, 'engine-r2modman'));
    writeFileSync(join(folder, 'engine-r2modman', 'r2modman-engine-3.2.23.zip'), 'x');
    const failures = failuresIn(folder, [build('3.2.23'), { name: 'vortex', version: '2.13.0', commit: B }]);
    assert.deepEqual(failures.map((each) => each.name), ['vortex']);
    await withFakeGitHub(async (github, state) => {
      await report(github, failures, 'https://run');
      state.issues[0].state = 'closed';
      await report(github, failures, 'https://run');
      assert.equal(state.issues.length, 1);
      assert.match(state.issues[0].body, /it broke/);
    });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the workflow keeps upstream code away from every right to write', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/engines.yml', import.meta.url), 'utf8');
  const jobs = Object.fromEntries([...workflow.split(/^jobs:$/m)[1].matchAll(/^  (\w+):\n([\s\S]*?)(?=^  \w+:$|(?![\s\S]))/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(Object.keys(jobs), ['look', 'build', 'publish', 'report']);
  assert.match(workflow, /^permissions: \{\}$/m);
  for (const [name, job] of Object.entries(jobs)) {
    if (/build\.mjs/.test(job)) {
      assert.equal(name, 'build');
      assert.doesNotMatch(job, /: write|GITHUB_TOKEN|github\.token|secrets\./);
    }
  }
  assert.match(jobs.publish, /vars\.PUBLISH_ENGINES == 'true'/);
  for (const [, action] of workflow.matchAll(/uses: (.+)/g)) assert.match(action, /^actions\/[a-z-]+@[0-9a-f]{40}$/);
  assert.doesNotMatch([...workflow.matchAll(/run: (.+)/g)].map((m) => m[1]).join('\n'), /\$\{\{/);
});
