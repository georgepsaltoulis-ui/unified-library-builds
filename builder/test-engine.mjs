import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runNode } from './run.mjs';

const TEST_LIMIT_MS = 60_000;

export function testEngine(testFolder, env) {
  const files = readdirSync(testFolder)
    .filter((file) => file.endsWith('.test.mjs'))
    .sort()
    .map((file) => join(testFolder, file));
  const args = ['--test', '--test-reporter=tap', '--test-force-exit', `--test-timeout=${TEST_LIMIT_MS}`, ...files];
  const output = runNode(args, { env });
  const count = (label) => Number(output.match(new RegExp(`^# ${label} (\\d+)`, 'm'))?.[1]);
  const [all, passed] = [count('tests'), count('pass')];
  if (!passed || passed !== all) throw new Error(`${passed} of ${all} engine tests passed. Every one has to run.`);
  console.log(`Every engine test ran and passed (${passed}).`);
}

if (import.meta.main) {
  const [testFolder] = process.argv.slice(2);
  if (!testFolder) {
    console.error('usage: node builder/test-engine.mjs <test folder>');
    process.exit(2);
  }
  testEngine(resolve(testFolder), {});
}
