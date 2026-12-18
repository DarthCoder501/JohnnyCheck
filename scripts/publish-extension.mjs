import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { CWS_PUBLISHER_ID, CWS_TOKEN } = process.env;
if (!CWS_TOKEN || !CWS_PUBLISHER_ID) throw new Error("Missing Chrome Web Store credentials");
const item = "/v2/publishers/" + encodeURIComponent(CWS_PUBLISHER_ID) +
  "/items/fbbjgkdaglibafmfdfghbahjgmgcjebc";

async function request(path, body, type = "application/json") {
  const response = await fetch("https://chromewebstore.googleapis.com" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: "Bearer " + CWS_TOKEN, "Content-Type": type },
    body,
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error("Store API " + response.status + ": " + await response.text());
  return response.json();
}

const zip = await readFile("release/red-storm-prof-ratings.zip");
const upload = await request("/upload" + item + ":upload", zip, "application/zip");
let state = upload.uploadState;
for (let attempt = 0; state === "IN_PROGRESS" && attempt < 30; attempt++) {
  await delay(5000);
  state = (await request(item + ":fetchStatus")).lastAsyncUploadState;
}
if (state !== "SUCCEEDED") throw new Error("Upload did not complete: " + state);

const result = await request(item + ":publish", JSON.stringify({ publishType: "DEFAULT_PUBLISH" }));
console.log("Chrome Web Store submission", result.state);
if (!["PENDING_REVIEW", "PUBLISHED", "PUBLISHED_TO_TESTERS"].includes(result.state)) {
  throw new Error("Check submission in the Chrome Web Store dashboard");
}
