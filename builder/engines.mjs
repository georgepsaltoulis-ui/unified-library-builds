import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ENGINE_NAMES = ['r2modman', 'vortex'];
export const INDEX_FILE = 'engine.json';

const VERSION = /^\d{1,9}(\.\d{1,9}){1,3}$/;
const COMMIT = /^[0-9a-f]{40}$/;

export function versionOfTag(tag) {
  const version = String(tag).replace(/^v/, '');
  return VERSION.test(version) ? version : undefined;
}

export function isCommit(text) {
  return COMMIT.test(text);
}

export function compareVersions(a, b) {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number));
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

export function folderOf(name) {
  if (!ENGINE_NAMES.includes(name)) throw new Error(`There is no engine "${name}". Engines: ${ENGINE_NAMES.join(', ')}`);
  return join(ROOT, 'engines', name);
}

export function pinOf(name) {
  const pin = JSON.parse(readFileSync(join(folderOf(name), 'upstream.json'), 'utf8'));
  return { ...pin, version: versionOfTag(pin.version) };
}

export function patchesOf(name) {
  const folder = join(folderOf(name), 'patches');
  return readdirSync(folder)
    .filter((file) => file.endsWith('.patch'))
    .sort()
    .map((file) => join(folder, file));
}

export function repositoryAddress() {
  return JSON.parse(readFileSync(join(ROOT, 'repository.json'), 'utf8')).address;
}

export function indexTag(name) {
  return `engine-${name}`;
}

export function versionTag(name, version) {
  return `engine-${name}-${version}`;
}

export function archiveName(name, version) {
  return `${name}-engine-${version}.zip`;
}
