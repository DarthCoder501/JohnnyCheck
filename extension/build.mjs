import * as esbuild from "esbuild";

const shared = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "chrome120",
  legalComments: "none",
};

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
