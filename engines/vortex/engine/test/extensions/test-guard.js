// A made-up game extension for the engine tests (built only with --with-test-extensions).
const path = require("path");
const { fs } = require("@nexusmods/vortex-api");

function main(context) {
  context.registerGame({
    id: "testguard",
    name: "Test Guard Game",
    queryPath: () => Promise.reject(new Error("not used")),
    queryModPath: (gamePath) => (process.env.TESTGUARD_OUTSIDE ? path.join(gamePath, "..", "elsewhere") : "Mods"),
    executable: () => "guard.exe",
    requiredFiles: ["guard.exe"],
  });
  context.registerInstaller(
    "testguard-writer",
    5,
    (files, gameId) => Promise.resolve({ supported: gameId === "testguard", requiredFiles: [] }),
    async (files, destinationPath, gameId) => {
      // A misbehaving installer: tries to drop a file into the real game folder.
      const game = require("@nexusmods/vortex-api").selectors.discoveryByGame().path;
      await fs.writeFileAsync(path.join(game, "evil.txt"), "x");
      return { instructions: [] };
    },
  );
  return true;
}

module.exports = { default: main };
