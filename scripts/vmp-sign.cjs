/**
 * VMP-signs an Electron build with castLabs EVS (free, needs a one-time signup).
 * Windows Widevine licenses for Apple Music generally require this; without it
 * you may only hear 30-second previews or get playback errors.
 *
 * Usage:
 *   npm run vmp:dev   -> signs node_modules/electron/dist so `npm start` works
 *   npm run dist      -> runs automatically as electron-builder's afterSign hook;
 *                        the build stops if the app can't be signed and verified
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
        "      then re-run this step."
    );
    return false;
  }
  const [cmd, pre] = py;
  console.log(`[vmp] Signing ${dir}`);
  // Without a terminal there's nobody to answer a login prompt: fail, don't hang.
  const noAsk = process.stdin.isTTY ? [] : ["--no-ask"];
  const r = spawnSync(cmd, [...pre, "-m", "castlabs_evs.vmp", ...noAsk, "sign-pkg", dir], { stdio: "inherit" });
  if (r.status !== 0) {
    console.warn("[vmp] Signing failed - see output above.");
    return false;
  }
  return true;
}

function verifyPackage(dir) {
  const [cmd, pre] = findPython();
  return spawnSync(cmd, [...pre, "-m", "castlabs_evs.vmp", "verify-pkg", dir], { stdio: "inherit" }).status === 0;
}

const signed = new Set();

// electron-builder afterSign hook (runs after the exe's icon and version info
// are written and any code signing, which is the order castLabs requires on
// Windows). An unsigned build only plays 30-second previews, so fail instead
// of producing an installer from it.
async function afterSign(context) {
  const dir = context.appOutDir;
  if (!signPackage(dir) || (process.platform !== "linux" && !verifyPackage(dir))) {
    throw new Error(
      "VMP signing failed, so no installer was built (it would only play 30-second previews). " +
        "See the [vmp] messages above. If your castLabs login has expired, run: python -m castlabs_evs.account reauth"
    );
  }
  signed.add(context.electronPlatformName);
}

// electron-builder skips afterSign when it does no signing step at all; don't
// let that turn into an installer either.
async function artifactBuildStarted() {
  if (process.platform === "win32" && !signed.has("win32")) {
    throw new Error("The app was not VMP-signed (the afterSign hook didn't run), so no installer was built.");
  }
}

module.exports = afterSign;
module.exports.afterSign = afterSign;
module.exports.artifactBuildStarted = artifactBuildStarted;

// CLI usage
if (require.main === module) {
  if (process.argv.includes("--dev")) {
    const electron = path.join(__dirname, "..", "node_modules", "electron");
    // Electron is downloaded on first use; fetch it now so there's something to sign.
    if (spawnSync(process.execPath, [path.join(electron, "install.js")], { stdio: "inherit" }).status !== 0) process.exit(1);
    process.exit(signPackage(path.join(electron, "dist")) ? 0 : 1);
  } else {
    const dir = process.argv[2];
    if (!dir) {
      console.error("usage: node scripts/vmp-sign.cjs <package-dir> | --dev");
      process.exit(2);
    }
    process.exit(signPackage(path.resolve(dir)) ? 0 : 1);
  }
}
