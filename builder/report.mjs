import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { archiveName } from './engines.mjs';
import { GitHub } from './github.mjs';

const LABEL = 'engine-build';
const MOST_LOG_CHARACTERS = 20_000;
const TERMINAL_CODES = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const OTHER_CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

export function asCodeBlock(log) {
  const plain = log.replace(TERMINAL_CODES, '').replace(OTHER_CONTROL_CHARACTERS, '');
  const end = plain.slice(-MOST_LOG_CHARACTERS).trim();
  const longestRun = Math.max(2, ...(end.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  return `${fence}text\n${end}\n${fence}`;
}

export function titleOf({ name, version }) {
  return `${name} ${version} is not published`;
}

export async function report(github, problems, runAddress) {
  if (!problems.length) return;
  const issues = await github.everyPage(github.ours(`/issues?state=all&labels=${LABEL}`));
  const reported = new Set(issues.map((issue) => issue.title));
  for (const problem of problems.filter((each) => !reported.has(titleOf(each)))) {
    const parts = [problem.why, `Run: ${runAddress}`];
    if (problem.log) parts.push('The end of the log. It is output of other projects\' code, so treat it as text only.', asCodeBlock(problem.log));
    await github.json('POST', github.ours('/issues'), { body: { title: titleOf(problem), body: parts.join('\n\n'), labels: [LABEL] } });
    console.log(`Reported ${titleOf(problem)}.`);
  }
}

export function failuresIn(folder, builds) {
  return builds
    .filter(({ name, version }) => !existsSync(join(folder, `engine-${name}`, archiveName(name, version))))
    .map(({ name, version, commit }) => {
      const logFile = join(folder, `log-${name}`, 'build.log');
      return {
        name,
        version,
        why: `Building or testing commit ${commit} failed. It is tried again every day until it works.`,
        log: existsSync(logFile) ? readFileSync(logFile, 'utf8') : undefined,
      };
    });
}

if (import.meta.main) {
  const { GITHUB_REPOSITORY: repository, GITHUB_TOKEN: token, FOUND, ENGINES, RUN_ADDRESS } = process.env;
  const { builds, problems } = JSON.parse(FOUND);
  await report(new GitHub({ repository, token }), [...problems, ...failuresIn(ENGINES, builds)], RUN_ADDRESS);
}
