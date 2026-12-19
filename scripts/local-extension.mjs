import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import {
  buildExtension,
  buildFirefoxManifest,
} from "../extension/build.mjs";

const LOCAL_FIREFOX_ID = "red-storm-prof-ratings-local@johnnycheck.workers.dev";

async function copySharedAssets(output, files) {
  await buildExtension(output + "/dist");
  await mkdir(output + "/icons", { recursive: true });
  for (const file of files) {
    await writeFile(output + "/" + file, await readFile("extension/" + file));
  }
}

async function computeRevision(output, files) {
  const hash = createHash("sha256");
  for (const file of [
    ...files,
    "manifest.json",
    "dist/popup.js",
    "dist/content-script.js",
    "dist/service-worker.js",
  ]) {
    hash.update(await readFile(output + "/" + file));
  }
  return hash.digest("hex");
}

function reloadScript(revision, includeImportScripts) {
  const prefix = includeImportScripts
    ? 'importScripts("dist/service-worker.js");\n'
    : "";
  return `${prefix}const api = globalThis.browser ?? globalThis.chrome;
async function checkBuild() {
  const response = await fetch(api.runtime.getURL("revision"), { cache: "no-store" });
  if (response.ok && await response.text() !== "${revision}") api.runtime.reload();
}
api.alarms.onAlarm.addListener(checkBuild);
api.alarms.create("check-build", { periodInMinutes: 0.5 });
setInterval(checkBuild, 1500);
`;
}

async function writeRevision(output, revision) {
  await writeFile(output + "/revision.tmp", revision);
  await rename(output + "/revision.tmp", output + "/revision");
}

const icons = (await readdir("extension/icons"))
  .sort()
  .map((name) => "icons/" + name);
const files = [...icons, "popup.html", "popup.css", "content.css"];
const baseManifest = JSON.parse(
  await readFile("extension/manifest.json", "utf8"),
);

// 1. Local Chrome unpacked build
const chromeOut = "local-extension";
await copySharedAssets(chromeOut, files);
const chromeManifest = structuredClone(baseManifest);
chromeManifest.name += " (Local)";
chromeManifest.permissions.push("alarms");
chromeManifest.background.service_worker = "reload.js";
await writeFile(chromeOut + "/manifest.json", JSON.stringify(chromeManifest));
const chromeRev = await computeRevision(chromeOut, files);
await writeFile(chromeOut + "/reload.js", reloadScript(chromeRev, true));
await writeRevision(chromeOut, chromeRev);

// 2. Local Firefox temporary add-on build
const firefoxOut = "local-extension-firefox";
await copySharedAssets(firefoxOut, files);
const firefoxManifest = buildFirefoxManifest(structuredClone(baseManifest), {
  id: LOCAL_FIREFOX_ID,
  scripts: ["dist/service-worker.js", "reload.js"],
});
firefoxManifest.name += " (Local)";
firefoxManifest.permissions.push("alarms");
await writeFile(
  firefoxOut + "/manifest.json",
  JSON.stringify(firefoxManifest, null, 2),
);
const firefoxRev = await computeRevision(firefoxOut, files);
await writeFile(firefoxOut + "/reload.js", reloadScript(firefoxRev, false));
await writeRevision(firefoxOut, firefoxRev);

console.log("Load unpacked (Chrome):", process.cwd() + "/" + chromeOut);
console.log(
  "Load temporary add-on (Firefox):",
  process.cwd() + "/" + firefoxOut + "/manifest.json",
);
