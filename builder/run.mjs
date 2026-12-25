import { spawnSync } from 'node:child_process';

const LIMIT_MS = 30 * 60_000;

export function run(program, args, { cwd, env = {} } = {}) {
  console.log(`> ${[program, ...args].join(' ')}`);
  const { status, stdout, error } = spawnSync(program, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: Infinity,
    windowsHide: true,
    timeout: LIMIT_MS,
  });
  process.stdout.write(stdout ?? '');
  if (error) throw error;
  if (status !== 0) throw new Error(`${program} ${args.join(' ')} failed (exit ${status})`);
  return stdout;
}

export function runNode(args, options) {
  return run(process.execPath, args, options);
}
