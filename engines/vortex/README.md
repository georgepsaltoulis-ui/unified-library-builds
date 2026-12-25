# The Vortex engine

Vortex's own game extensions and its FOMOD installer, run by Node.js without a window. Unified Library
starts it and talks to it over standard input and output.

| | |
|---|---|
| Upstream | <https://github.com/Nexus-Mods/Vortex> |
| Version here | 2.12.0 |
| Commit | `a1de492abd5e1a6a93c3ff53fe042023e1537167` |
| Licence | GPL-3.0 ([`LICENSE`](LICENSE), [`NOTICE.md`](NOTICE.md)) |

`engine/` is our source with its tests, `patches/` our changes to Vortex's source, `upstream.json` the
version above, and `games.json` the games every newer version must still support.

## Build it yourself

You need a 64-bit Windows 10 or 11 PC with 3 GB of free space, and:

* [Git for Windows](https://git-scm.com/download/win) (made with 2.55.0; any recent version works);
* [Node.js](https://nodejs.org/download/release/v24.19.0/) **24.19.0**, 64-bit, with the npm it comes with.

Everything else is downloaded into the folder below. Nothing is installed on the PC.

Open PowerShell in an empty folder with a short path, such as `C:\build`, and run these commands in
order. For a released file, first set the three values from its release notes; the ones here are for
2.12.0.

```powershell
$version = "2.12.0"
$commit = "a1de492abd5e1a6a93c3ff53fe042023e1537167"
$builds = "main"

git clone https://github.com/georgepsaltoulis-ui/unified-library-builds
cd unified-library-builds
git checkout $builds

git init upstream
git -C upstream config core.autocrlf false
git -C upstream config core.longpaths true
git -C upstream fetch --depth 1 https://github.com/Nexus-Mods/Vortex.git $commit
git -C upstream checkout FETCH_HEAD
Get-ChildItem engines\vortex\patches\*.patch | ForEach-Object { git -C upstream apply $_.FullName }

$pin = Get-Content engines\vortex\upstream.json -Raw | ConvertFrom-Json
$pin.version = $version
[IO.File]::WriteAllText("$PWD\engines\vortex\upstream.json", ($pin | ConvertTo-Json))

cd engines\vortex\engine
npm.cmd ci --ignore-scripts
cd ..\..\..

node engines\vortex\engine\build.mjs upstream finished --packages=packages.json
```

It is ready when the last lines say how many game extensions were built, with 0 skipped. There are no
patches today. Vortex's own packages are not installed: the engine needs only the few in
`engine\package-lock.json`.

## Test it

The tests use an engine that also holds a few made-up extensions, so build that one beside it.

```powershell
node engines\vortex\engine\build.mjs upstream test-engine --with-test-extensions
$env:VORTEX_ENGINE_DIR = "$PWD\test-engine"
node builder\test-engine.mjs engines\vortex\engine\test
node builder\games.mjs vortex finished\engine.cjs engines\vortex\games.json
```

The third line ends with `Every engine test ran and passed`, the last with `Every one of the … known
games is there`.

## Pack it and compare

```powershell
node builder\pack.mjs vortex $version $commit finished packages.json out
Get-FileHash "out\vortex-engine-$version.zip" -Algorithm SHA256
```

The hash must be the `sha256` in the release's `engine.json` (PowerShell shows it in capitals). The
build is repeatable: the same commits give the same file byte for byte, in any folder. A different
hash means a different source, commit or package, or a changed file.

## All of it in one command

This is what the workflow runs. It works in `work\` and leaves the archive in `out\`.

```powershell
node builder\build.mjs vortex --version $version --commit $commit
```
