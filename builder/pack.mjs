import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { archiveName, folderOf, isCommit, pinOf, repositoryAddress, versionOfTag, versionTag } from './engines.mjs';
import { repeatableZip } from './zip.mjs';

const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;

function filesUnder(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function packageFolderOf(file) {
  if (!file.split(sep).includes('node_modules')) return undefined;
  for (let folder = dirname(file); folder !== dirname(folder); folder = dirname(folder)) {
    const manifest = join(folder, 'package.json');
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).version) return folder;
  }
  return undefined;
}

function describePackage(folder) {
  const { name, version, license, repository, author } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'));
  const source = repository?.url ?? repository;
  const facts = [
    `${name} ${version}`,
    `Licence: ${typeof license === 'string' ? license : JSON.stringify(license ?? 'not stated')}`,
    source && `Source: ${source}`,
    author && `Author: ${author.name ?? author}`,
  ].filter(Boolean);
  const texts = readdirSync(folder)
    .filter((file) => LICENCE_FILE.test(file))
    .sort()
    .map((file) => readFileSync(join(folder, file), 'utf8').replaceAll('\r\n', '\n').trim());
  return { key: `${name} ${version}`, text: [facts.join('\n'), ...texts].join('\n\n') };
}

export function thirdPartyNotice(bundledFiles) {
  const folders = new Set(bundledFiles.map(packageFolderOf).filter(Boolean));
  const packages = new Map([...folders].map(describePackage).map(({ key, text }) => [key, text]));
  const line = '-'.repeat(80);
  const texts = [...packages.keys()].sort().map((key) => packages.get(key));
  return ['Other projects whose code is part of this engine.', ...texts].join(`\n\n${line}\n\n`) + '\n';
}

function sourceNotice(name, version, commit) {
  const folder = `${repositoryAddress()}/tree/${versionTag(name, version)}/engines/${name}`;
  return [
    `This engine was built from https://github.com/${pinOf(name).repo}`,
    `version ${version}, commit ${commit}`,
    `https://github.com/${pinOf(name).repo}/tree/${commit}`,
    '',
    'Our part of the source, the patches, the lock files and the instructions for building it:',
    folder,
    '',
  ].join('\n');
}

export function sha256(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function pack({ name, version, commit, engineFolder, packagesFile, outFolder }) {
  const files = filesUnder(engineFolder).map((path) => ({
    name: relative(engineFolder, path).replaceAll(sep, '/'),
    content: readFileSync(path),
  }));
  const installed = files.map((file) => file.name).filter((file) => file.endsWith('/package.json'));
  const bundled = [
    ...JSON.parse(readFileSync(packagesFile, 'utf8')),
    ...installed.map((file) => join(engineFolder, file)),
  ];
  files.push(
    { name: 'LICENSE', content: readFileSync(join(folderOf(name), 'LICENSE')) },
    { name: 'NOTICE.md', content: readFileSync(join(folderOf(name), 'NOTICE.md')) },
    { name: 'SOURCE.txt', content: Buffer.from(sourceNotice(name, version, commit)) },
    { name: 'THIRD-PARTY.txt', content: Buffer.from(thirdPartyNotice(bundled)) },
  );
  const archive = repeatableZip(files);
  const file = join(outFolder, archiveName(name, version));
  mkdirSync(outFolder, { recursive: true });
  writeFileSync(file, archive);
  console.log(`${file}\n${archive.length} bytes, SHA-256 ${sha256(archive)}`);
  return file;
}

if (import.meta.main) {
  const [name, tag, commit, engineFolder, packagesFile, outFolder] = process.argv.slice(2);
  const version = versionOfTag(tag);
  if (!outFolder || !version || !isCommit(commit)) {
    console.error('usage: node builder/pack.mjs <r2modman|vortex> <version> <commit> <engine folder> <packages.json> <out folder>');
    process.exit(2);
  }
  pack({
    name,
    version,
    commit,
    engineFolder: resolve(engineFolder),
    packagesFile: resolve(packagesFile),
    outFolder: resolve(outFolder),
  });
}
