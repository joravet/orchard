/**
 * VMP-signs an Electron build with castLabs EVS (free, needs a one-time signup).
 * Windows Widevine licenses for Apple Music generally require this; without it
 * you may only hear 30-second previews or get playback errors.
 *
 * Usage:
 *   npm run vmp:dev   -> signs node_modules/electron/dist so `npm start` works
 *   npm run dist      -> runs automatically as electron-builder's afterSign hook
 *
 * One-time setup:
 *   python -m pip install --upgrade castlabs-evs
 *   python -m castlabs_evs.account signup
 */
const { spawnSync } = require("node:child_process");
const path = require("node:path");

function findPython() {
  const candidates =
    process.platform === "win32"
      ? [["py", ["-3"]], ["python", []], ["python3", []]]
      : [["python3", []], ["python", []]];
  for (const [cmd, pre] of candidates) {
    const r = spawnSync(cmd, [...pre, "-c", "import castlabs_evs"], { stdio: "ignore", shell: false });
    if (r.status === 0) return [cmd, pre];
  }
  return null;
}

function signPackage(dir) {
  if (process.platform === "linux") {
    console.log("[vmp] Linux Widevine does not use VMP - nothing to sign.");
    return true;
  }
  const py = findPython();
  if (!py) {
    console.warn(
      "[vmp] castlabs-evs not found. Install it with:\n" +
        "        python -m pip install --upgrade castlabs-evs\n" +
        "        python -m castlabs_evs.account signup\n" +
        "      then re-run this step. Skipping VMP signing for now."
    );
    return false;
  }
  const [cmd, pre] = py;
  console.log(`[vmp] Signing ${dir}`);
  const r = spawnSync(cmd, [...pre, "-m", "castlabs_evs.vmp", "sign-pkg", dir], { stdio: "inherit" });
  if (r.status !== 0) {
    console.warn("[vmp] Signing failed - see output above.");
    return false;
  }
  return true;
}

// electron-builder afterSign hook (runs after code signing, which is the order
// castLabs requires on Windows).
module.exports = async function afterSign(context) {
  signPackage(context.appOutDir);
};

// CLI usage
if (require.main === module) {
  if (process.argv.includes("--dev")) {
    const dist = path.join(__dirname, "..", "node_modules", "electron", "dist");
    process.exit(signPackage(dist) ? 0 : 1);
  } else {
    const dir = process.argv[2];
    if (!dir) {
      console.error("usage: node scripts/vmp-sign.cjs <package-dir> | --dev");
      process.exit(2);
    }
    process.exit(signPackage(path.resolve(dir)) ? 0 : 1);
  }
}
