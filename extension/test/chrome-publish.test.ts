import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error ESM release script has no .d.ts
import { publishChromeExtension } from "../../scripts/publish-extension.mjs";

describe("Chrome Web Store publisher", () => {
  it("cancels an existing PENDING_REVIEW submission before uploading and publishing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rspr-cws-cancel-"));
    const zipPath = join(dir, "chrome.zip");
    writeFileSync(zipPath, "fake-chrome-zip");

    const calls: Array<{ method: string; url: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      calls.push({ method, url });

      if (url.endsWith(":fetchStatus")) {
        return Response.json({
          submittedItemRevisionStatus: { state: "PENDING_REVIEW" },
        });
      }
      if (url.endsWith(":cancelSubmission")) {
        return Response.json({});
      }
      if (url.endsWith(":upload")) {
        return Response.json({ uploadState: "SUCCEEDED" });
      }
      if (url.endsWith(":publish")) {
        return Response.json({ state: "PENDING_REVIEW" });
      }
      return new Response("Unexpected", { status: 404 });
    };

    try {
      const result = (await publishChromeExtension({
        token: "test-token",
        publisherId: "pub-123",
        zipPath,
        fetchImpl: fakeFetch,
        sleepImpl: async () => undefined,
      })) as { state: string };

      expect(result.state).toBe("PENDING_REVIEW");
      expect(calls.map((c) => `${c.method} ${c.url.split("/items/")[1]}`)).toEqual([
        "GET fbbjgkdaglibafmfdfghbahjgmgcjebc:fetchStatus",
        "POST fbbjgkdaglibafmfdfghbahjgmgcjebc:cancelSubmission",
        "POST fbbjgkdaglibafmfdfghbahjgmgcjebc:upload",
        "POST fbbjgkdaglibafmfdfghbahjgmgcjebc:publish",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uploads directly without cancelSubmission when no review is pending and polls IN_PROGRESS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rspr-cws-ok-"));
    const zipPath = join(dir, "chrome.zip");
    writeFileSync(zipPath, "fake-chrome-zip");

    const calls: string[] = [];
    let statusChecks = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push(url.split(":").pop() ?? url);

      if (url.endsWith(":fetchStatus")) {
        statusChecks += 1;
        if (statusChecks === 1) {
          return Response.json({
            publishedItemRevisionStatus: { state: "PUBLISHED" },
          });
        }
        return Response.json({ lastAsyncUploadState: "SUCCEEDED" });
      }
      if (url.endsWith(":upload")) {
        return Response.json({ uploadState: "IN_PROGRESS" });
      }
      if (url.endsWith(":publish")) {
        return Response.json({ state: "PUBLISHED" });
      }
      return new Response("Unexpected", { status: 404 });
    };

    try {
      const result = (await publishChromeExtension({
        token: "test-token",
        publisherId: "pub-123",
        zipPath,
        fetchImpl: fakeFetch,
        sleepImpl: async () => undefined,
        pollIntervalMs: 1,
      })) as { state: string };

      expect(result.state).toBe("PUBLISHED");
      expect(calls).toEqual(["fetchStatus", "upload", "fetchStatus", "publish"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
