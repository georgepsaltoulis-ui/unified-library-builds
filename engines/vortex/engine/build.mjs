import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const withTest = args.includes('--with-test-extensions');
const packagesFile = args.find((a) => a.startsWith('--packages='))?.slice('--packages='.length);
const [vortex, out] = args.filter((a) => !a.startsWith('--')).map((p) => resolve(p));
if (!vortex || !out) {
  console.error('usage: node engine/build.mjs <vortex-dir> <out-dir> [--with-test-extensions] [--packages=<file>]');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, 'package.json'));
const esbuild = require('esbuild');
const shims = join(here, 'src', 'shims');
const rendererExt = join(vortex, 'src', 'renderer', 'src', 'extensions');

const STUB = 'vortex-stub';
const SHARED_STATE = 'unified-library-vortex-state';
const stateSource = join(here, 'src', 'state.ts');
const aliasPlugin = {
  name: 'vortex-aliases',
  setup(build) {
    build.onResolve({ filter: /^\.{1,2}\/(\.\.\/)*state$/ }, (a) =>
      resolve(a.resolveDir, a.path) + '.ts' === stateSource ? { path: SHARED_STATE, external: true } : undefined,
    );
    build.onResolve({ filter: /^(@nexusmods\/vortex-api|vortex-api)$/ }, () => ({ path: join(shims, 'vortexApi.ts') }));
    build.onResolve({ filter: /^@vortex-upstream\// }, (a) => {
      const base = join(rendererExt, a.path.slice('@vortex-upstream/'.length));
      return { path: ['.ts', '.tsx', '/index.ts'].map((e) => base + e).find(existsSync) ?? base };
    });
    build.onResolve({ filter: /\/util\/getVortexPath$/ }, () => ({ path: join(shims, 'getVortexPath.ts') }));
    build.onResolve({ filter: /\/util\/util$/ }, () => ({ path: join(shims, 'util.ts') }));
    build.onResolve({ filter: /\/gamemode_management\/selectors$/ }, () => ({ path: join(shims, 'selectors.ts') }));
    build.onResolve({ filter: /^(react|react-i18next|react-redux|react-dnd)$/ }, (a) => ({
      path: join(shims, 'ui', `${a.path}.ts`),
    }));
    build.onResolve({ filter: /^[^./]/ }, async (a) => {
      if (a.pluginData === STUB || a.path === '@nexusmods/fomod-installer-native') return;
      const r = await build.resolve(a.path, { kind: a.kind, resolveDir: a.resolveDir, pluginData: STUB });
      return r.errors.length ? { path: a.path, namespace: STUB } : r;
    });
    build.onLoad({ filter: /.*/, namespace: STUB }, (a) => ({
      contents: `const f=()=>p;const p=new Proxy(f,{get:(t,k)=>k==='__esModule'||k==='then'?undefined:k===Symbol.toPrimitive?()=>'':p,apply:()=>p,construct:()=>p});module.exports=p;//${a.path}`,
      loader: 'js',
    }));
  },
};

const inputs = new Set();
async function bundle(options) {
  const { metafile } = await esbuild.build({ ...common, ...options, metafile: true });
  for (const input of Object.keys(metafile.inputs)) inputs.add(input);
}
const common = {
  bundle: true,
  minify: true,
  keepNames: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  logLevel: 'error',
  plugins: [aliasPlugin],
  external: ['@nexusmods/fomod-installer-native'],
  loader: { '.node': 'empty' },
  nodePaths: [join(here, 'node_modules')],
};

rmSync(join(out, 'extensions'), { recursive: true, force: true });
mkdirSync(join(out, 'extensions'), { recursive: true });
await bundle({ entryPoints: [stateSource], outfile: join(out, 'node_modules', SHARED_STATE, 'index.js') });
await bundle({ entryPoints: [join(here, 'src', 'main.ts')], outfile: join(out, 'engine.cjs') });

const gamesDir = join(vortex, 'extensions', 'games');
const built = [];
const skipped = [];
for (const dir of readdirSync(gamesDir).sort()) {
  const entry = ['index.js', 'index.ts'].map((f) => join(gamesDir, dir, 'src', f)).find(existsSync);
  if (!entry) continue;
  try {
    await bundle({ entryPoints: [entry], outfile: join(out, 'extensions', `${dir}.cjs`) });
    built.push(dir);
  } catch (e) {
    skipped.push(`${dir}: ${String(e.message).split('\n')[0]}`);
  }
}
function shouldCopyNativeFile(path) {
  if (/[\\/](src-native|build)$/.test(path)) return false;
  const prebuildsMatch = /[\\/]prebuilds[\\/]([^\\/]+)/.exec(path);
  return !prebuildsMatch || prebuildsMatch[1] === 'win32-x64';
}

for (const pkg of ['@nexusmods/fomod-installer-native', 'node-gyp-build']) {
  const from = join(here, 'node_modules', pkg);
  if (!existsSync(from)) {
    console.error(`${pkg} is missing: run npm ci beside build.mjs first`);
    process.exit(1);
  }
  cpSync(from, join(out, 'node_modules', pkg), { recursive: true, filter: shouldCopyNativeFile });
}
if (withTest) {
  const testDir = join(here, 'test', 'extensions');
  for (const f of readdirSync(testDir).filter((f) => f.endsWith('.js'))) {
    await bundle({ entryPoints: [join(testDir, f)], outfile: join(out, 'extensions', `${f.slice(0, -3)}.cjs`) });
  }
}
if (packagesFile) writeFileSync(packagesFile, JSON.stringify([...inputs].map((input) => resolve(input))));
writeFileSync(join(out, 'extensions.json'), JSON.stringify({ built, skipped }, null, 1));
console.log(`engine built: ${built.length} game extensions, ${skipped.length} skipped`);
for (const s of skipped) console.log(`  skipped ${s}`);
