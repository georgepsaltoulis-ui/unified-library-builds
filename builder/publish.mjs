import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { INDEX_FILE, archiveName, compareVersions, indexTag, isCommit, pinOf, repositoryAddress, versionOfTag, versionTag } from './engines.mjs';
import { GitHub } from './github.mjs';
import { RECORDS } from './look.mjs';
import { sha256 } from './pack.mjs';

export function indexOf({ name, version, commit, publishedAt }, archive) {
  return {
    version,
    commit,
    published_at: publishedAt,
    engine_api: pinOf(name).engine_api,
    file: archiveName(name, version),
    size: archive.length,
    sha256: sha256(archive),
  };
}

function versionNotes({ name, version, commit }, index, sourceCommit) {
  const { repo } = pinOf(name);
  const instructions = `${repositoryAddress()}/blob/${sourceCommit}/engines/${name}/README.md`;
  return [
    `The ${name} engine for Unified Library, built from [${repo} ${version}](https://github.com/${repo}/tree/${commit}) (commit \`${commit}\`).`,
    `[How to build this exact file yourself](${instructions}): check out commit \`${sourceCommit}\` of this repository, then use version \`${version}\` and commit \`${commit}\`.`,
    `\`${index.file}\`, ${index.size} bytes, SHA-256 \`${index.sha256}\``,
    'Not affiliated with Valve, Nexus Mods or r2modman.',
  ].join('\n\n');
}

function indexNotes(name) {
  return `Unified Library reads \`${INDEX_FILE}\` here to find the newest ${name} engine. The engines themselves have a release each, \`${versionTag(name, '<version>')}\`.`;
}

async function newRelease(github, { tag, title, notes, sourceCommit, draft }) {
  const body = { tag_name: tag, name: title, body: notes, target_commitish: sourceCommit, draft, prerelease: true, make_latest: 'false' };
  return github.json('POST', github.ours('/releases'), { body });
}

async function removeDrafts(github, tag) {
  const releases = await github.everyPage(github.ours('/releases'));
  for (const { id } of releases.filter((each) => each.draft && each.tag_name === tag)) {
    await github.send('DELETE', github.ours(`/releases/${id}`));
  }
}

async function publishVersion(github, build, archive, sourceCommit) {
  const tag = versionTag(build.name, build.version);
  const existing = await github.assetText(await github.releaseByTag(tag), INDEX_FILE);
  if (existing) return existing;
  await removeDrafts(github, tag);
  const index = indexOf(build, archive);
  const text = `${JSON.stringify(index, null, 2)}\n`;
  const title = `${build.name} engine ${build.version}`;
  const draft = await newRelease(github, { tag, title, notes: versionNotes(build, index, sourceCommit), sourceCommit, draft: true });
  await github.replaceAsset(draft, index.file, archive);
  await github.replaceAsset(draft, INDEX_FILE, Buffer.from(text));
  await github.json('PATCH', github.ours(`/releases/${draft.id}`), { body: { draft: false, prerelease: true, make_latest: 'false' } });
  return text;
}

async function pointIndexAt(github, { name, version }, text, sourceCommit) {
  const tag = indexTag(name);
  const release =
    (await github.releaseByTag(tag)) ??
    (await newRelease(github, { tag, title: `Newest ${name} engine`, notes: indexNotes(name), sourceCommit, draft: false }));
  const current = await github.assetText(release, INDEX_FILE);
  if (current && compareVersions(JSON.parse(current).version, version) > 0) return;
  await github.replaceAsset(release, INDEX_FILE, Buffer.from(text));
}

export async function publish(github, build, archive, sourceCommit) {
  const text = await publishVersion(github, build, archive, sourceCommit);
  await pointIndexAt(github, build, text, sourceCommit);
  console.log(`${build.name} ${build.version} is published.`);
}

export function withNewCommits(records, seen) {
  const merged = { ...records };
  for (const [name, commits] of Object.entries(seen)) merged[name] = { ...commits, ...records[name] };
  return merged;
}

export async function remember(github, seen) {
  const path = github.ours(`/contents/${RECORDS}`);
  const { sha, content } = await github.json('GET', path);
  const before = JSON.parse(Buffer.from(content, 'base64').toString('utf8'));
  const after = withNewCommits(before, seen);
  if (JSON.stringify(after) === JSON.stringify(before)) return;
  const text = `${JSON.stringify(after, null, 2)}\n`;
  await github.json('PUT', path, { body: { message: 'Remember which commits new upstream releases name', content: Buffer.from(text).toString('base64'), sha } });
}

async function publishRun({ GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, GITHUB_SHA: sourceCommit, FOUND, ENGINES }) {
  const github = new GitHub({ repository, token });
  const { builds, seen } = JSON.parse(FOUND);
  await remember(github, seen);
  for (const build of builds) {
    const file = join(ENGINES, `engine-${build.name}`, archiveName(build.name, build.version));
    if (existsSync(file)) await publish(github, build, readFileSync(file), sourceCommit);
    else console.log(`${build.name} ${build.version} was not built.`);
  }
}

function writeIndexBeside(file, name, tag, commit, publishedAt) {
  const version = versionOfTag(tag);
  if (!version || !isCommit(commit) || basename(file) !== archiveName(name, version)) throw new Error('The archive, version and commit do not belong together.');
  const index = indexOf({ name, version, commit, publishedAt }, readFileSync(file));
  writeFileSync(join(dirname(file), INDEX_FILE), `${JSON.stringify(index, null, 2)}\n`);
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'index' && rest.length === 5) writeIndexBeside(...rest);
  else if (command === 'release') await publishRun(process.env);
  else {
    console.error('usage: node builder/publish.mjs index <archive> <r2modman|vortex> <version> <commit> <upstream publish time>\n       node builder/publish.mjs release');
    process.exit(2);
  }
}
