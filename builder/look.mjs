import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_NAMES, INDEX_FILE, ROOT, compareVersions, indexTag, isCommit, pinOf, versionOfTag } from './engines.mjs';
import { GitHub } from './github.mjs';

export const RECORDS = 'records/upstream-commits.json';
const DAYS_TO_WAIT = 7;
const DAY_MS = 24 * 60 * 60_000;

export function commitsOfTags(listing) {
  const commits = {};
  for (const line of listing.split('\n').filter(Boolean)) {
    const [commit, reference] = line.split('\t');
    const isPeeled = reference.endsWith('^{}');
    const tag = reference.replace('refs/tags/', '').replace('^{}', '');
    if (isPeeled || !(tag in commits)) commits[tag] = commit;
  }
  return commits;
}

export function choose({ name, pin, releases, commits, recorded, publishedVersion, now }) {
  const known = { ...recorded, [pin.version]: pin.commit };
  const seen = {};
  const problems = [];
  const usable = [];
  for (const { tag_name: tag, draft, prerelease, published_at: publishedAt } of releases) {
    const version = versionOfTag(tag);
    if (draft || prerelease || !version || compareVersions(version, pin.version) < 0) continue;
    const commit = commits[tag];
    if (!isCommit(commit)) continue;
    if (known[version] && known[version] !== commit) {
      problems.push({ name, version, why: `The tag ${tag} named commit ${known[version]} and now names ${commit}. It is not built.` });
      continue;
    }
    seen[version] = commit;
    if (now - Date.parse(publishedAt) >= DAYS_TO_WAIT * DAY_MS) usable.push({ name, version, commit, publishedAt });
  }
  const newest = usable.sort((a, b) => compareVersions(b.version, a.version))[0];
  const isNeeded = newest && !(publishedVersion && compareVersions(newest.version, publishedVersion) <= 0);
  return { build: isNeeded ? newest : undefined, seen, problems };
}

function tagsOf(repository) {
  const { status, stdout, stderr } = spawnSync('git', ['ls-remote', '--tags', `https://github.com/${repository}.git`], { encoding: 'utf8' });
  if (status !== 0) throw new Error(`git ls-remote failed: ${stderr}`);
  return commitsOfTags(stdout);
}

async function look(github) {
  const records = JSON.parse(readFileSync(join(ROOT, RECORDS), 'utf8'));
  const found = { builds: [], seen: {}, problems: [] };
  for (const name of ENGINE_NAMES) {
    const pin = pinOf(name);
    const index = github.repository && (await github.assetText(await github.releaseByTag(indexTag(name)), INDEX_FILE));
    const { build, seen, problems } = choose({
      name,
      pin,
      releases: await github.newestReleases(pin.repo),
      commits: tagsOf(pin.repo),
      recorded: records[name],
      publishedVersion: index && JSON.parse(index).version,
      now: Date.now(),
    });
    if (build) found.builds.push(build);
    found.seen[name] = seen;
    found.problems.push(...problems);
  }
  return found;
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, GITHUB_OUTPUT: output } = process.env;
  const found = await look(new GitHub({ repository, token }));
  console.log(JSON.stringify(found, null, 2));
  if (output) appendFileSync(output, `found=${JSON.stringify(found)}\nbuilds=${JSON.stringify(found.builds)}\n`);
}
