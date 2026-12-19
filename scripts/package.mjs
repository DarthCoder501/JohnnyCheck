import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFirefoxManifest } from "../extension/build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION_ENTRIES = [
  "manifest.json",
  "content.css",
  "popup.html",
  "popup.css",
  "dist",
  "icons",
];

const SOURCE_ENTRIES = [
  "package.json",
  "package-lock.json",
  "tsconfig.base.json",
  "README.md",
  "extension/manifest.json",
  "extension/build.mjs",
  "extension/tsconfig.json",
  "extension/popup.html",
  "extension/popup.css",
  "extension/content.css",
  "extension/icons",
  "extension/src",
  "shared/src",
  "shared/tsconfig.json",
  "scripts/package.mjs",
];

export function packageReleases(repoRoot = root) {
  execFileSync(process.execPath, ["extension/build.mjs"], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  const extensionDir = join(repoRoot, "extension");
  const releaseDir = join(repoRoot, "release");
  rmSync(releaseDir, { recursive: true, force: true });
  mkdirSync(releaseDir, { recursive: true });

  // 1. Chrome Web Store bundle
  const chromeZip = join(releaseDir, "red-storm-prof-ratings.zip");
  execFileSync("zip", ["-r", "-X", chromeZip, ...EXTENSION_ENTRIES], {
    cwd: extensionDir,
    stdio: "inherit",
  });

  // 2. Firefox Add-ons (AMO) bundle
  const firefoxZip = join(releaseDir, "red-storm-prof-ratings-firefox.zip");
  const firefoxStage = mkdtempSync(join(tmpdir(), "rspr-firefox-pkg-"));
  try {
    for (const entry of EXTENSION_ENTRIES) {
      if (entry === "manifest.json") continue;
      cpSync(join(extensionDir, entry), join(firefoxStage, entry), {
        recursive: true,
      });
    }
    const baseManifest = JSON.parse(
      readFileSync(join(extensionDir, "manifest.json"), "utf8"),
    );
    const firefoxManifest = buildFirefoxManifest(baseManifest);
    writeFileSync(
      join(firefoxStage, "manifest.json"),
      JSON.stringify(firefoxManifest, null, 2) + "\n",
    );
    execFileSync("zip", ["-r", "-X", firefoxZip, ...EXTENSION_ENTRIES], {
      cwd: firefoxStage,
      stdio: "inherit",
    });
  } finally {
    rmSync(firefoxStage, { recursive: true, force: true });
  }

  // 3. Reproducible source archive for Mozilla AMO reviewers
  const sourceZip = join(releaseDir, "red-storm-prof-ratings-source.zip");
  execFileSync(
    "zip",
    ["-r", "-X", sourceZip, ...SOURCE_ENTRIES, "-x", "*.DS_Store"],
    {
      cwd: repoRoot,
      stdio: "inherit",
    },
  );

  return { chromeZip, firefoxZip, sourceZip };
}

if (import.meta.main) {
  packageReleases();
}
