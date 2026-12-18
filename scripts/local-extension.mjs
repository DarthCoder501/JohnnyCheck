import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { buildExtension } from "../extension/build.mjs";

const output = "local-extension";
await buildExtension(output + "/dist");
await mkdir(output + "/icons", { recursive: true });
const icons = (await readdir("extension/icons")).sort().map(name => "icons/" + name);
const files = [...icons, "popup.html", "popup.css", "content.css"];
for (const file of files) {
  await writeFile(output + "/" + file, await readFile("extension/" + file));
}
const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8"));
manifest.name += " (Local)";
manifest.permissions.push("alarms");
manifest.background.service_worker = "reload.js";
await writeFile(output + "/manifest.json", JSON.stringify(manifest));

// The old worker compares its bundled revision to the last completed build.
const hash = createHash("sha256");
for (const file of [...files, "manifest.json", "dist/popup.js", "dist/content-script.js", "dist/service-worker.js"]) {
  hash.update(await readFile(output + "/" + file));
}
const revision = hash.digest("hex");
await writeFile(output + "/reload.js", `
importScripts("dist/service-worker.js");
async function checkBuild() {
  const response = await fetch(chrome.runtime.getURL("revision"), { cache: "no-store" });
  if (response.ok && await response.text() !== "${revision}") chrome.runtime.reload();
}
chrome.alarms.onAlarm.addListener(checkBuild);
chrome.alarms.create("check-build", { periodInMinutes: 0.5 });
setInterval(checkBuild, 1500);
`);
await writeFile(output + "/revision.tmp", revision);
await rename(output + "/revision.tmp", output + "/revision");
console.log("Load unpacked:", process.cwd() + "/" + output);
