import * as esbuild from "esbuild";

export const FIREFOX_ADDON_ID =
  "red-storm-prof-ratings@johnnycheck.workers.dev";
export const FIREFOX_MIN_VERSION = "140.0";

const shared = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome120", "firefox140"],
  legalComments: "none",
};

/** Converts the Chrome MV3 manifest into a Firefox MV3 manifest with event-page background and Gecko metadata. */
export function buildFirefoxManifest(base, options = {}) {
  const { background, ...rest } = base;
  const worker = background?.service_worker ?? "dist/service-worker.js";
  const scripts = options.scripts ?? [worker];
  const addonId = options.id ?? FIREFOX_ADDON_ID;
  return {
    ...rest,
    background: {
      scripts,
    },
    browser_specific_settings: {
      gecko: {
        id: addonId,
        strict_min_version: FIREFOX_MIN_VERSION,
        data_collection_permissions: {
          required: ["none"],
        },
      },
    },
  };
}

export async function buildExtension(outdir) {
  await esbuild.build({
    ...shared,
    entryPoints: {
      popup: "extension/src/popup.ts",
      "content-script": "extension/src/content-script.ts",
      "service-worker": "extension/src/service-worker.ts",
    },
    outdir,
  });
}

if (import.meta.main) {
  await buildExtension("extension/dist");
  await esbuild.build({
    ...shared,
    entryPoints: { "chip-hook": "e2e/chip-hook.ts" },
    outdir: "e2e/dist",
  });
}
