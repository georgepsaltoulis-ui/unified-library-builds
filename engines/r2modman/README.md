# The r2modman engine

r2modman's own code for finding, installing and ordering mods from Thunderstore, run by Node.js without
a window. Unified Library starts it and talks to it over standard input and output.

| | |
|---|---|
| Upstream | <https://github.com/ebkr/r2modmanPlus> |
| Version here | 3.2.22 |
| Commit | `b2b4cbde5829e6d4319e333293aef65c7537a4ec` |
| Licence | MIT ([`LICENSE`](LICENSE), [`NOTICE.md`](NOTICE.md)) |

`engine/` is our source with its tests, `patches/` our changes to r2modman's source, `upstream.json` the
version above, and `games.json` the games every newer version must still support.

## Build it yourself

You need a 64-bit Windows 10 or 11 PC with 3 GB of free space, and:

* [Git for Windows](https://git-scm.com/download/win) (made with 2.55.0; any recent version works);
* [Node.js](https://nodejs.org/download/release/v24.19.0/) **24.19.0**, 64-bit, with the npm it comes with.

Everything else is downloaded into the folder below. Nothing is installed on the PC.

Open PowerShell in an empty folder with a short path, such as `C:\build`, and run these commands in
order. For a released file, first set the three values from its release notes; the ones here are for
3.2.22.

```powershell
$version = "3.2.22"
$commit = "b2b4cbde5829e6d4319e333293aef65c7537a4ec"
$builds = "main"

git clone https://github.com/georgepsaltoulis-ui/unified-library-builds
cd unified-library-builds
git checkout $builds

git init upstream
git -C upstream config core.autocrlf false
git -C upstream config core.longpaths true
git -C upstream fetch --depth 1 https://github.com/ebkr/r2modmanPlus.git $commit
git -C upstream checkout FETCH_HEAD
Get-ChildItem engines\r2modman\patches\*.patch | ForEach-Object { git -C upstream apply $_.FullName }

cd builder
npm.cmd ci --ignore-scripts
cd ..\upstream
node ..\builder\node_modules\pnpm\bin\pnpm.mjs install --frozen-lockfile --ignore-scripts --ignore-pnpmfile
cd ..

node engines\r2modman\engine\build.mjs upstream finished\engine.cjs --packages=packages.json
```

It is ready when the last line says `engine written to`. esbuild warns about direct `eval` in a
package that r2modman uses; that is expected.

## Test it

```powershell
$env:R2MODMAN_UPSTREAM_DIR = "$PWD\upstream"
$env:R2MODMAN_ENGINE = "$PWD\finished\engine.cjs"
node builder\test-engine.mjs engines\r2modman\engine\test
node builder\games.mjs r2modman finished\engine.cjs engines\r2modman\games.json
```

The first ends with `Every engine test ran and passed`, the second with `Every one of the … known
games is there`. Node 24.19.0 may print `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)` when
an engine closes; it changes nothing.

## Pack it and compare

```powershell
node builder\pack.mjs r2modman $version $commit finished packages.json out
Get-FileHash "out\r2modman-engine-$version.zip" -Algorithm SHA256
```

The hash must be the `sha256` in the release's `engine.json` (PowerShell shows it in capitals). The
build is repeatable: the same commits give the same file byte for byte, in any folder. A different
hash means a different source, commit or package, or a changed file.

## All of it in one command

This is what the workflow runs. It works in `work\` and leaves the archive in `out\`.

```powershell
node builder\build.mjs r2modman --version $version --commit $commit
```
