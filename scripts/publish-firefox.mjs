import { createHmac, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export const FIREFOX_ADDON_ID =
  "red-storm-prof-ratings@johnnycheck.workers.dev";
export const AMO_API_BASE = "https://addons.mozilla.org/api/v5";
export const APPROVAL_NOTES =
  "Built with Node 24. Run `npm ci && npm run package` in this source archive to reproduce release/red-storm-prof-ratings-firefox.zip.";

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/** Creates a short-lived HS256 JWT accepted by the Mozilla Add-ons v5 API. */
export function createAmoJwt(
  issuer,
  secret,
  nowMs = Date.now(),
  jti = randomBytes(16).toString("hex"),
) {
  const issuedAt = Math.floor(nowMs / 1000);
  const header = base64UrlJson({ alg: "HS256", typ: "JWT" });
  const payload = base64UrlJson({
    iss: issuer,
    jti,
    iat: issuedAt,
    exp: issuedAt + 60,
  });
  const unsigned = `${header}.${payload}`;
  const signature = createHmac("sha256", secret)
    .update(unsigned)
    .digest("base64url");
  return `${unsigned}.${signature}`;
}

export async function publishFirefoxExtension({
  issuer,
  secret,
  addonId = FIREFOX_ADDON_ID,
  zipPath = "release/red-storm-prof-ratings-firefox.zip",
  sourceZipPath = "release/red-storm-prof-ratings-source.zip",
  channel = "listed",
  apiBase = AMO_API_BASE,
  fetchImpl = globalThis.fetch,
  sleepImpl = delay,
  maxPollAttempts = 30,
  pollIntervalMs = 5000,
}) {
  if (!issuer || !secret) {
    throw new Error(
      "Missing Firefox Add-ons API credentials (AMO_JWT_ISSUER, AMO_JWT_SECRET)",
    );
  }
  if (!addonId) {
    throw new Error("Missing Firefox add-on ID (AMO_ADDON_ID)");
  }

  async function request(path, options = {}) {
    const token = createAmoJwt(issuer, secret);
    const response = await fetchImpl(apiBase + path, {
      ...options,
      headers: {
        Authorization: `JWT ${token}`,
        ...(options.headers ?? {}),
      },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const body = await response.text();
      if (response.status === 404 && path.includes("/versions/")) {
        throw new Error(
          `AMO API 404 for add-on "${addonId}": create the initial listing on addons.mozilla.org first, then re-run this release. Response: ${body}`,
        );
      }
      throw new Error(`AMO API ${response.status}: ${body}`);
    }
    return response.json();
  }

  const [zipBytes, sourceBytes] = await Promise.all([
    readFile(zipPath),
    readFile(sourceZipPath),
  ]);

  const uploadForm = new FormData();
  uploadForm.append(
    "upload",
    new Blob([zipBytes], { type: "application/zip" }),
    "red-storm-prof-ratings-firefox.zip",
  );
  uploadForm.append("channel", channel);

  let upload = await request("/addons/upload/", {
    method: "POST",
    body: uploadForm,
  });

  for (
    let attempt = 0;
    !upload.processed && attempt < maxPollAttempts;
    attempt++
  ) {
    await sleepImpl(pollIntervalMs);
    upload = await request(`/addons/upload/${encodeURIComponent(upload.uuid)}/`);
  }

  if (!upload.processed) {
    throw new Error(`AMO upload validation timed out (${upload.uuid})`);
  }
  if (!upload.valid) {
    throw new Error(
      `AMO upload failed validation: ${JSON.stringify(upload.validation ?? upload)}`,
    );
  }

  const versionForm = new FormData();
  versionForm.append("upload", upload.uuid);
  versionForm.append(
    "source",
    new Blob([sourceBytes], { type: "application/zip" }),
    "red-storm-prof-ratings-source.zip",
  );
  versionForm.append("approval_notes", APPROVAL_NOTES);

  const version = await request(
    `/addons/addon/${encodeURIComponent(addonId)}/versions/`,
    {
      method: "POST",
      body: versionForm,
    },
  );

  return version;
}

if (import.meta.main) {
  const result = await publishFirefoxExtension({
    issuer: process.env.AMO_JWT_ISSUER,
    secret: process.env.AMO_JWT_SECRET,
    addonId: process.env.AMO_ADDON_ID || FIREFOX_ADDON_ID,
  });
  console.log(
    "Firefox Add-ons submission",
    result.version ?? "(submitted)",
    result.file?.status ?? "",
  );
}
