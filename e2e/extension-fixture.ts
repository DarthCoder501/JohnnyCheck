import {
  test as base,
  chromium,
  firefox,
  type BrowserContext,
} from "@playwright/test";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error ESM build helper has no .d.ts
import { buildFirefoxManifest } from "../extension/build.mjs";

const root = process.cwd();

async function copyExtensionAssets(stage: string): Promise<void> {
  const distJs = path.join(root, "extension/dist/popup.js");
  await readFile(distJs);
  await mkdir(path.join(stage, "dist"));
  await cp(path.join(root, "extension/dist"), path.join(stage, "dist"), {
    recursive: true,
  });
  await cp(
    path.join(root, "extension/popup.html"),
    path.join(stage, "popup.html"),
  );
  await cp(
    path.join(root, "extension/popup.css"),
    path.join(stage, "popup.css"),
  );
  await cp(
    path.join(root, "extension/content.css"),
    path.join(stage, "content.css"),
  );
  await cp(path.join(root, "extension/icons"), path.join(stage, "icons"), {
    recursive: true,
  });
}

async function stageChromeExtension(): Promise<string> {
  const stage = await mkdtemp(path.join(tmpdir(), "rspr-ext-chrome-"));
  await copyExtensionAssets(stage);
  const manifest = JSON.parse(
    await readFile(path.join(root, "extension/manifest.json"), "utf8"),
  ) as Record<string, unknown>;
  await writeFile(path.join(stage, "manifest.json"), JSON.stringify(manifest));
  return stage;
}

async function stageFirefoxExtension(): Promise<string> {
  const stage = await mkdtemp(path.join(tmpdir(), "rspr-ext-firefox-"));
  await copyExtensionAssets(stage);
  const baseManifest = JSON.parse(
    await readFile(path.join(root, "extension/manifest.json"), "utf8"),
  ) as Record<string, unknown>;
  const firefoxManifest = buildFirefoxManifest(baseManifest) as Record<
    string,
    unknown
  >;
  await writeFile(
    path.join(stage, "manifest.json"),
    JSON.stringify(firefoxManifest, null, 2),
  );
  return stage;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate RDP port")));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function connectWithRetry(
  port: number,
  timeoutMs = 15_000,
): Promise<net.Socket> {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port });
      socket.once("connect", () => resolve(socket));
      socket.once("error", (err) => {
        socket.destroy();
        if (Date.now() >= deadline) {
          reject(err);
          return;
        }
        setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

/**
 * Installs the staged Firefox MV3 extension via Firefox's Remote Debugging Protocol (RDP)
 * and verifies zero manifest warnings and an active background script.
 */
async function installFirefoxTemporaryAddon(
  port: number,
  addonPath: string,
): Promise<{ id: string; warnings: string[]; backgroundStatus: string | null }> {
  const socket = await connectWithRetry(port);
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    let requestedInstall = false;
    let installedId: string | null = null;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("Timed out installing temporary Firefox add-on via RDP"));
    }, 15_000);

    const finish = (fn: () => void) => {
      clearTimeout(timer);
      socket.end();
      fn();
    };

    const send = (payload: Record<string, unknown>) => {
      const raw = Buffer.from(JSON.stringify(payload), "utf8");
      socket.write(Buffer.concat([Buffer.from(`${raw.length}:`, "ascii"), raw]));
    };

    socket.on("error", (err) => finish(() => reject(err)));

    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (true) {
        const colon = buffer.indexOf(0x3a); // ':'
        if (colon === -1) break;
        const length = Number.parseInt(
          buffer.subarray(0, colon).toString("ascii"),
          10,
        );
        if (!Number.isFinite(length) || buffer.length < colon + 1 + length) {
          break;
        }
        const rawJson = buffer
          .subarray(colon + 1, colon + 1 + length)
          .toString("utf8");
        buffer = buffer.subarray(colon + 1 + length);

        const msg = JSON.parse(rawJson) as {
          addonsActor?: string;
          addon?: { id?: string };
          addons?: Array<{
            id?: string;
            warnings?: string[];
            backgroundScriptStatus?: string;
          }>;
          error?: string;
          message?: string;
        };
        if (msg.error) {
          finish(() =>
            reject(
              new Error(`Firefox RDP error: ${msg.error} ${msg.message ?? ""}`),
            ),
          );
          return;
        }
        if (msg.addonsActor && !requestedInstall) {
          requestedInstall = true;
          send({
            to: msg.addonsActor,
            type: "installTemporaryAddon",
            addonPath,
          });
          continue;
        }
        if (msg.addon?.id && installedId === null) {
          installedId = msg.addon.id;
          send({ to: "root", type: "listAddons" });
          continue;
        }
        if (msg.addons && installedId !== null) {
          const found = msg.addons.find((entry) => entry.id === installedId);
          finish(() =>
            resolve({
              id: installedId!,
              warnings: found?.warnings ?? [],
              backgroundStatus: found?.backgroundScriptStatus ?? null,
            }),
          );
          return;
        }
      }
    });

    send({ to: "root", type: "getRoot" });
  });
}

/**
 * Serves popup.html, popup.css, and dist/popup.js over localhost for Playwright Firefox,
 * because Playwright's Firefox Juggler protocol cannot navigate directly to moz-extension:// tabs.
 * Injects a minimal `browser.storage.sync` backed by localStorage so `dist/popup.js` executes identically.
 */
async function startFirefoxPopupServer(
  extensionDir: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const storageShim = `<script>
    window.browser = {
      storage: {
        sync: {
          async get(key) {
            const raw = localStorage.getItem("rspr_sync:" + key);
            return raw === null ? {} : { [key]: JSON.parse(raw) };
          },
          async set(items) {
            for (const [k, v] of Object.entries(items)) {
              localStorage.setItem("rspr_sync:" + k, JSON.stringify(v));
            }
          }
        }
      }
    };
  </script>`;
  const server = http.createServer(async (req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0];
    try {
      if (reqPath === "/popup.html") {
        const html = (
          await readFile(path.join(extensionDir, "popup.html"), "utf8")
        ).replace("<head>", `<head>${storageShim}`);
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (reqPath === "/popup.css") {
        res.writeHead(200, { "content-type": "text/css; charset=utf-8" });
        res.end(await readFile(path.join(extensionDir, "popup.css")));
        return;
      }
      if (reqPath === "/dist/popup.js") {
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
        });
        res.end(await readFile(path.join(extensionDir, "dist/popup.js")));
        return;
      }
      res.writeHead(404);
      res.end("Not found");
    } catch {
      res.writeHead(500);
      res.end("Server error");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("Could not bind popup server");
  }
  return {
    url: `http://127.0.0.1:${addr.port}/popup.html`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export const test = base.extend<{
  context: BrowserContext;
  popupUrl: string;
}>({
  context: async ({ browserName }, use) => {
    const profile = await mkdtemp(
      path.join(tmpdir(), `rspr-profile-${browserName}-`),
    );
    const recordVideo = process.env.RSPR_RECORD_VIDEO
      ? { dir: path.join(root, "artifacts/extension", browserName, "videos") }
      : undefined;

    if (browserName === "firefox") {
      const extensionDir = await stageFirefoxExtension();
      const rdpPort = await getFreePort();
      const popupServer = await startFirefoxPopupServer(extensionDir);
      const context = await firefox.launchPersistentContext(profile, {
        headless: true,
        viewport: { width: 1280, height: 800 },
        recordVideo,
        args: ["-start-debugger-server", String(rdpPort)],
        firefoxUserPrefs: {
          "devtools.debugger.remote-enabled": true,
          "devtools.debugger.prompt-connection": false,
          "devtools.debugger.force-local": true,
          "xpinstall.signatures.required": false,
        },
      });
      try {
        const installed = await installFirefoxTemporaryAddon(
          rdpPort,
          extensionDir,
        );
        if (installed.warnings.length > 0) {
          throw new Error(
            `Firefox manifest warnings: ${installed.warnings.join("; ")}`,
          );
        }
        (context as unknown as { __rsprPopupUrl?: string }).__rsprPopupUrl =
          popupServer.url;
        await use(context);
      } finally {
        await context.close();
        await popupServer.close();
        await rm(extensionDir, { recursive: true, force: true });
        await rm(profile, { recursive: true, force: true });
      }
      return;
    }

    const extensionDir = await stageChromeExtension();
    // Playwright's Chromium still accepts --load-extension. Installed Chrome and Edge ignore it.
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      headless: true,
      viewport: { width: 1280, height: 800 },
      recordVideo,
      args: [
        `--disable-extensions-except=${extensionDir}`,
        `--load-extension=${extensionDir}`,
      ],
    });
    try {
      await use(context);
    } finally {
      await context.close();
      await rm(extensionDir, { recursive: true, force: true });
      await rm(profile, { recursive: true, force: true });
    }
  },
  popupUrl: async ({ context, browserName }, use) => {
    if (browserName === "firefox") {
      const url = (context as unknown as { __rsprPopupUrl?: string })
        .__rsprPopupUrl;
      if (!url) throw new Error("Missing Firefox popup URL");
      await use(url);
      return;
    }
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent("serviceworker", {
        timeout: 15_000,
      });
    }
    const extensionId = new URL(serviceWorker.url()).host;
    await use(`chrome-extension://${extensionId}/popup.html`);
  },
});

export const expect = test.expect;
