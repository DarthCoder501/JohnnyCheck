import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export const CWS_API_BASE = "https://chromewebstore.googleapis.com";
export const CWS_ITEM_ID = "fbbjgkdaglibafmfdfghbahjgmgcjebc";

export async function publishChromeExtension({
  token,
  publisherId,
  itemId = CWS_ITEM_ID,
  zipPath = "release/red-storm-prof-ratings.zip",
  apiBase = CWS_API_BASE,
  fetchImpl = globalThis.fetch,
  sleepImpl = delay,
  maxPollAttempts = 30,
  pollIntervalMs = 5000,
}) {
  if (!token || !publisherId) {
    throw new Error("Missing Chrome Web Store credentials");
  }

  const item =
    "/v2/publishers/" +
    encodeURIComponent(publisherId) +
    "/items/" +
    encodeURIComponent(itemId);

  async function request(path, body, type = "application/json") {
    const response = await fetchImpl(apiBase + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": type },
      body,
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(
        "Store API " + response.status + ": " + (await response.text()),
      );
    }
    return response.json();
  }

  // Cancel any prior submission still waiting in review so this newer release can upload.
  const current = await request(item + ":fetchStatus");
  if (current.submittedItemRevisionStatus?.state === "PENDING_REVIEW") {
    await request(item + ":cancelSubmission", "{}");
    console.log("Canceled previous Chrome Web Store submission in review");
  }

  const zip = await readFile(zipPath);
  const upload = await request("/upload" + item + ":upload", zip, "application/zip");
  let state = upload.uploadState;
  for (
    let attempt = 0;
    state === "IN_PROGRESS" && attempt < maxPollAttempts;
    attempt++
  ) {
    await sleepImpl(pollIntervalMs);
    state = (await request(item + ":fetchStatus")).lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED") {
    throw new Error("Upload did not complete: " + state);
  }

  const result = await request(
    item + ":publish",
    JSON.stringify({ publishType: "DEFAULT_PUBLISH" }),
  );
  if (
    !["PENDING_REVIEW", "PUBLISHED", "PUBLISHED_TO_TESTERS"].includes(
      result.state,
    )
  ) {
    throw new Error("Check submission in the Chrome Web Store dashboard");
  }
  return result;
}

if (import.meta.main) {
  const result = await publishChromeExtension({
    token: process.env.CWS_TOKEN,
    publisherId: process.env.CWS_PUBLISHER_ID,
  });
  console.log("Chrome Web Store submission", result.state);
}
