# Builds for Unified Library

Ready-made parts for Unified Library, a mod platform for the Steam client on Windows. Each part has
its own folder with its source, its licence and instructions for building it yourself. The finished
files are in this repository's [releases](../../releases), not in its history.

| Folder | What it is | Licence |
|---|---|---|
| [`engines/r2modman`](engines/r2modman/README.md) | r2modman's mod handling without its window | MIT |
| [`engines/vortex`](engines/vortex/README.md) | Vortex's game extensions and FOMOD installer without its window | GPL-3.0 |
| `builder` | The scripts that build, test and publish the engines | MIT |

## Releases

* `engine-<name>-<version>` holds one engine: a zip and `engine.json` with its size and SHA-256. The
  notes link to the instructions at the exact commit it was built from.
* `engine-<name>` holds only `engine.json` of the newest one. Unified Library reads that file.

GitHub's "latest release" means nothing here.

## How a new version is made

Once a day `.github/workflows/engines.yml` looks for upstream releases that are at least 7 days old.
It builds the exact commit with the lock files in this repository, without running install scripts,
then runs every engine test and checks that no supported game is gone. Upstream code only runs in a
job that can read this repository and nothing more. If a tag that was seen before names another
commit, that version is refused. A version that fails gets one issue.

`records/upstream-commits.json` is where those commits are remembered. The workflow writes it.

Engines are published only while the repository variable `PUBLISH_ENGINES` is `true`. Without it the
workflow builds and tests, and publishes and records nothing.

---

Not affiliated with Valve, Nexus Mods, Vortex, r2modman or Thunderstore. "Steam" is a trademark of
Valve Corporation.
