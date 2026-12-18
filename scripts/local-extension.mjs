import { cp, readFile, writeFile } from "node:fs/promises";
import { buildExtension } from "../extension/build.mjs";

const output = "local-extension";
await buildExtension(output + "/dist");
for (const file of ["icons", "popup.html", "popup.css", "content.css"]) {
  await cp("extension/" + file, output + "/" + file, { recursive: true });
}
const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8"));
manifest.name += " (Local)";
manifest.permissions.push("alarms");
manifest.background.service_worker = "reload.js";
await writeFile(output + "/manifest.json", JSON.stringify(manifest));

// The old worker compares its bundled revision to the last completed build.
const revision = crypto.randomUUID();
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
await writeFile(output + "/revision", revision);
console.log("Load unpacked:", process.cwd() + "/" + output);
