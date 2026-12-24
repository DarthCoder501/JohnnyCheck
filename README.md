# Red Storm Professor Ratings

Unofficial Chrome and Firefox extension. It is not affiliated with St. John's University, Rate My Professors, or Ellucian.

On the Banner 9 class-results grid, the extension reads the instructor, campus, and subject already on the row. It asks a Cloudflare Worker for a Rate My Professors score and draws that score under the name. The extension does not call St. John's servers, and it does not read session cookies or student records.

```mermaid
flowchart LR
  page[Class search page] --> ext[Chrome / Firefox extension]
  ext --> worker[Cloudflare Worker]
  worker --> rmp[Rate My Professors]
```

The page only paints. The Worker does the match, the caches, and the rate limit. Shared code in `shared/` is imported by both.

Start with [ARCHITECTURE.md](ARCHITECTURE.md). The first section is one diagram. The next section defines the words. The `docs/` folder is the contract for the coding agent. It is not the place to learn the system.

## Repository map

| Path | What lives there |
| --- | --- |
| `extension/` | Content script, background script / service worker, popup, and styles. Runs in Chrome and Firefox. |
| `worker/` | Cloudflare Worker. Routes, colo cache, KV, rate limit, Rate My Professors search, privacy page. |
| `shared/` | Types and rules both sides import. Names, campus, cache keys, batch size, ranking. |
| `docs/` | Agent reference. Product rules, Banner DOM notes, unpacked install steps. |
| `extension/test/`, `worker/test/`, `shared/test/` | Vitest. |
| `e2e/` | Playwright (Chromium and Firefox). Separate from `npm test`. |

## Checks

```bash
npm test
npm run typecheck
```

`npm test` does not call the production Worker or Rate My Professors. `npm run test:e2e` builds the extension and runs Playwright across both Chromium and Firefox.

### Offline performance checks

Run `node scripts/benchmark-grid.mjs 1f80c9b` to compare the working tree with the pre-optimization revision in Chromium and Firefox. It reports median milliseconds across five runs of 200 single-row replacements on a 100-row table with 24 recurring names. The fixture runs each scheduled frame immediately, counting DOM edits, mutation handling, and chip creation. It excludes display refresh waits and network latency. The key count measures browser storage reads after the initial paint.

Run `node scripts/benchmark-ratings.mjs` separately for cold and KV-backed searches with simulated network delays. It checks requests and KV operations for 24 Queens instructors. Neither benchmark contacts the deployed Worker or measures live account usage.

## Local development

```bash
npm run dev:extension
```

On macOS with Node 24, leave the watcher running. It builds and auto-reloads both local development copies whenever `extension/` or `shared/src/` changes:

- **Chrome:** Enable Developer mode at `chrome://extensions`, choose **Load unpacked**, and select `local-extension/`.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on...**, and select `local-extension-firefox/manifest.json`.

Disable other copies while testing. Refresh an open Banner page when ready to pick up the new content script. The watcher never refreshes registration forms for you.

## Chrome Web Store and Firefox Add-ons releases

CI runs type checks, unit tests, and Chromium + Firefox UI tests on pushes and pull requests. Download the Chrome ZIP, Firefox ZIP, Firefox source archive, and browser screenshots from the Actions run. For live Banner and Worker smoke tests, run `npm run test:e2e` locally.

`npm run package` builds three release archives in `release/`:
- `red-storm-prof-ratings.zip` (Chrome Web Store)
- `red-storm-prof-ratings-firefox.zip` (Firefox Add-ons / AMO)
- `red-storm-prof-ratings-source.zip` (clean source archive uploaded to AMO for reviewer verification)

To release to **both** stores automatically, increase `version` in `extension/manifest.json`, merge to `main`, then tag that commit with the matching version (for example `v0.1.4`) and push the tag. CI validates the tag and runs two parallel publish jobs:

1. **Chrome Web Store (`publish-chrome`)** uses GitHub OIDC and Google Workload Identity Federation.
   - Repository variables: `CWS_PROVIDER` (full provider resource name), `CWS_SERVICE_ACCOUNT` (email linked to the publisher), and `CWS_PUBLISHER_ID`.
2. **Firefox Add-ons / AMO (`publish-firefox`)** uses Mozilla's Add-ons v5 API with HS256 JWT auth (`scripts/publish-firefox.mjs`).
   - One-time setup: upload the initial `release/red-storm-prof-ratings-firefox.zip` and `release/red-storm-prof-ratings-source.zip` once on [addons.mozilla.org Developer Hub](https://addons.mozilla.org/developers/addon/submit/distribution) to create the listing for `red-storm-prof-ratings@johnnycheck.workers.dev`, then generate API keys at [AMO API Credentials](https://addons.mozilla.org/developers/addon/api/key/).
   - Repository secrets: `AMO_JWT_ISSUER` (JWT issuer) and `AMO_JWT_SECRET` (JWT secret).
   - Optional repository variable: `AMO_ADDON_ID` (defaults to `red-storm-prof-ratings@johnnycheck.workers.dev`).

Ordinary branch pushes only build and test.

## Worker

```bash
npm run dev:worker
```

`npm run deploy:worker` publishes the Worker. That needs a Cloudflare account, and this repo does not run it for you. The Rate My Professors token is the Wrangler var `rmpToken`. It is not in the extension bundle and it is not committed. See the comment in `worker/wrangler.toml`.
