import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const packagesFile = args.find((a) => a.startsWith('--packages='))?.slice('--packages='.length);
const [upstream, out] = args.filter((a) => !a.startsWith('--')).map((p) => resolve(p));
if (!upstream || !out) {
  console.error('usage: node engine/build.mjs <upstream-dir> <out.cjs> [--packages=<file>]');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const target = join(upstream, 'src', 'headless');
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(here, 'src'), target, { recursive: true });

const require = createRequire(join(upstream, 'package.json'));
function loadEsbuild() {
  try {
    return require('esbuild');
  } catch {
    const store = join(upstream, 'node_modules', '.pnpm');
    const dir = readdirSync(store).find((d) => /^esbuild@\d/.test(d));
    if (!dir) throw new Error('esbuild not found: run pnpm install in the upstream folder first');
    return createRequire(join(store, dir, 'node_modules', 'esbuild', 'package.json'))('esbuild');
  }
}
const esbuild = loadEsbuild();
const replacements = new Map([
  [join(upstream, 'src', 'r2mm', 'manager', 'PackageDexieStore.ts'), join(target, 'PackageStore.ts')],
  [join(upstream, 'src', 'r2mm', 'manager', 'SettingsDexieStore.ts'), join(target, 'SettingsStore.ts')],
]);

mkdirSync(dirname(out), { recursive: true });
const { metafile } = await esbuild.build({
  metafile: true,
  entryPoints: [join(target, 'main.ts')],
  bundle: true,
  minify: true,
  keepNames: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: out,
  logLevel: 'warning',
  plugins: [
    {
      name: 'replace-electron-only',
      setup(build) {
        build.onResolve({ filter: /(Package|Settings)DexieStore$/ }, (args) => {
          const to = replacements.get(resolve(args.resolveDir, args.path) + '.ts');
          return to ? { path: to } : undefined;
        });
      },
    },
  ],
  define: {
    'import.meta.env.MODE': '"production"',
    'import.meta.env': '{"MODE":"production"}',
  },
});
if (packagesFile) writeFileSync(packagesFile, JSON.stringify(Object.keys(metafile.inputs).map((input) => resolve(input))));
console.log(`engine written to ${out}`);
