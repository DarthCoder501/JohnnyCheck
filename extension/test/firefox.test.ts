import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extensionApi } from "../src/browser-api";
// @ts-expect-error ESM build helper has no .d.ts
import { buildFirefoxManifest, FIREFOX_ADDON_ID, FIREFOX_MIN_VERSION } from "../build.mjs";
// @ts-expect-error ESM release script has no .d.ts
import { createAmoJwt, publishFirefoxExtension } from "../../scripts/publish-firefox.mjs";

const baseManifest = JSON.parse(
  readFileSync(new URL("../manifest.json", import.meta.url), "utf8"),
) as {
  manifest_version: number;
  name: string;
  version: string;
  permissions: string[];
  host_permissions: string[];
  content_scripts: { matches: string[]; css: string[]; js: string[] }[];
  background: { service_worker: string };
  icons: Record<string, string>;
  action: { default_popup: string; default_icon: Record<string, string> };
};

describe("cross-browser extensionApi()", () => {
  const globals = globalThis as {
    browser?: unknown;
    chrome?: unknown;
  };
  const origBrowser = globals.browser;
  const origChrome = globals.chrome;

  afterEach(() => {
    if (origBrowser === undefined) delete globals.browser;
    else globals.browser = origBrowser;
    if (origChrome === undefined) delete globals.chrome;
    else globals.chrome = origChrome;
  });

  it("prefers browser over chrome when both exist (Firefox)", () => {
    const firefoxApi = { runtime: {} };
    const chromeApi = { runtime: {} };
    globals.browser = firefoxApi;
    globals.chrome = chromeApi;
    expect(extensionApi()).toBe(firefoxApi);
  });

  it("falls back to chrome when browser is undefined (Chromium)", () => {
    const chromeApi = { runtime: {} };
    delete globals.browser;
    globals.chrome = chromeApi;
    expect(extensionApi()).toBe(chromeApi);
  });

  it("returns undefined outside an extension runtime", () => {
    delete globals.browser;
    delete globals.chrome;
    expect(extensionApi()).toBeUndefined();
  });
});

describe("Firefox MV3 manifest builder", () => {
  it("converts background.service_worker to background.scripts and adds Gecko settings", () => {
    const firefox = buildFirefoxManifest(baseManifest) as {
      manifest_version: number;
      version: string;
      permissions: string[];
      host_permissions: string[];
      content_scripts: { matches: string[]; css: string[]; js: string[] }[];
      background: { scripts?: string[]; service_worker?: string };
      browser_specific_settings: {
        gecko: {
          id: string;
          strict_min_version: string;
          data_collection_permissions: { required: string[] };
        };
      };
    };

    expect(firefox.manifest_version).toBe(3);
    expect(firefox.version).toBe(baseManifest.version);
    expect(firefox.permissions).toEqual(baseManifest.permissions);
    expect(firefox.host_permissions).toEqual(baseManifest.host_permissions);
    expect(firefox.content_scripts).toEqual(baseManifest.content_scripts);
    expect(firefox.background).toEqual({
      scripts: ["dist/service-worker.js"],
    });
    expect(firefox.background.service_worker).toBeUndefined();
    expect(firefox.browser_specific_settings).toEqual({
      gecko: {
        id: FIREFOX_ADDON_ID,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: {
          required: ["none"],
        },
      },
    });
  });

  it("supports custom local addon id and reload scripts", () => {
    const local = buildFirefoxManifest(baseManifest, {
      id: "local-test@example.com",
      scripts: ["dist/service-worker.js", "reload.js"],
    }) as {
      background: { scripts: string[] };
      browser_specific_settings: { gecko: { id: string } };
    };
    expect(local.background.scripts).toEqual([
      "dist/service-worker.js",
      "reload.js",
    ]);
    expect(local.browser_specific_settings.gecko.id).toBe(
      "local-test@example.com",
    );
  });
});

describe("Firefox AMO publisher", () => {
  it("creates a valid HS256 JWT with issuer, jti, iat, and 60s expiry", () => {
    const token = createAmoJwt("user:12345:678", "super-secret", 1_700_000_000_000, "nonce-1") as string;
    const parts = token.split(".");
    expect(parts).toHaveLength(3);
    const [headB64, payloadB64, sig] = parts;
    const header = JSON.parse(Buffer.from(headB64!, "base64url").toString("utf8")) as {
      alg: string;
      typ: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64!, "base64url").toString("utf8")) as {
      iss: string;
      jti: string;
      iat: number;
      exp: number;
    };
    expect(header).toEqual({ alg: "HS256", typ: "JWT" });
    expect(payload).toEqual({
      iss: "user:12345:678",
      jti: "nonce-1",
      iat: 1_700_000_000,
      exp: 1_700_000_060,
    });
    const expectedSig = createHmac("sha256", "super-secret")
      .update(`${headB64}.${payloadB64}`)
      .digest("base64url");
    expect(sig).toBe(expectedSig);
  });

  it("uploads the Firefox ZIP, polls validation, and creates a version with source archive", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rspr-amo-test-"));
    const zipPath = join(dir, "firefox.zip");
    const sourceZipPath = join(dir, "source.zip");
    writeFileSync(zipPath, "fake-firefox-zip");
    writeFileSync(sourceZipPath, "fake-source-zip");

    const calls: Array<{ url: string; method: string; auth: string | null; formKeys: string[] }> = [];
    let pollCount = 0;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const formKeys: string[] = [];
      if (init?.body instanceof FormData) {
        for (const [k] of init.body.entries()) formKeys.push(k);
      }
      calls.push({ url, method, auth: headers.get("Authorization"), formKeys });

      if (url.endsWith("/addons/upload/") && method === "POST") {
        return Response.json({ uuid: "up-123", processed: false, valid: false });
      }
      if (url.endsWith("/addons/upload/up-123/") && method === "GET") {
        pollCount += 1;
        return Response.json({
          uuid: "up-123",
          processed: pollCount >= 2,
          valid: pollCount >= 2,
        });
      }
      if (url.includes("/versions/") && method === "POST") {
        return Response.json({
          id: 99,
          version: "0.1.3",
          file: { status: "unreviewed" },
        });
      }
      return new Response("Not found", { status: 404 });
    };

    try {
      const result = (await publishFirefoxExtension({
        issuer: "user:1:2",
        secret: "secret",
        addonId: FIREFOX_ADDON_ID,
        zipPath,
        sourceZipPath,
        fetchImpl: fakeFetch,
        sleepImpl: async () => undefined,
        pollIntervalMs: 1,
      })) as { version: string; file: { status: string } };

      expect(result.version).toBe("0.1.3");
      expect(result.file.status).toBe("unreviewed");
      expect(calls).toHaveLength(4);
      expect(calls[0]?.method).toBe("POST");
      expect(calls[0]?.formKeys).toEqual(["upload", "channel"]);
      expect(calls[0]?.auth).toMatch(/^JWT [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
      expect(calls[3]?.method).toBe("POST");
      expect(calls[3]?.url).toContain(encodeURIComponent(FIREFOX_ADDON_ID));
      expect(calls[3]?.formKeys).toEqual(["upload", "source", "approval_notes"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when AMO validation rejects the upload", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rspr-amo-fail-"));
    const zipPath = join(dir, "firefox.zip");
    const sourceZipPath = join(dir, "source.zip");
    writeFileSync(zipPath, "zip");
    writeFileSync(sourceZipPath, "src");

    const fakeFetch: typeof fetch = async () =>
      Response.json({
        uuid: "bad-1",
        processed: true,
        valid: false,
        validation: { errors: 1, messages: [{ message: "Invalid manifest" }] },
      });

    try {
      await expect(
        publishFirefoxExtension({
          issuer: "user:1:2",
          secret: "secret",
          zipPath,
          sourceZipPath,
          fetchImpl: fakeFetch,
          sleepImpl: async () => undefined,
        }),
      ).rejects.toThrow(/Invalid manifest/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
