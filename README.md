# Red Storm Professor Ratings

Unofficial Chrome extension. It is not affiliated with St. John's University, Rate My Professors, or Ellucian.

On the Banner 9 class-results grid, the extension reads the instructor, campus, and subject already on the row. It asks a Cloudflare Worker for a Rate My Professors score and draws that score under the name. The extension does not call St. John's servers, and it does not read session cookies or student records.

```mermaid
flowchart LR
  page[Class search page] --> ext[Chrome extension]
  ext --> worker[Cloudflare Worker]
  worker --> rmp[Rate My Professors]
```

The page only paints. The Worker does the match, the caches, and the rate limit. Shared code in `shared/` is imported by both.

Start with [ARCHITECTURE.md](ARCHITECTURE.md). The first section is one diagram. The next section defines the words. The `docs/` folder is the contract for the coding agent. It is not the place to learn the system.

## Repository map

| Path | What lives there |
| --- | --- |
| `extension/` | Content script, service worker, popup, and styles. This is what runs in Chrome. |
| `worker/` | Cloudflare Worker. Routes, colo cache, KV, rate limit, Rate My Professors search, privacy page. |
| `shared/` | Types and rules both sides import. Names, campus, cache keys, batch size, ranking. |
| `docs/` | Agent reference. Product rules, Banner DOM notes, unpacked install steps. |
| `extension/test/`, `worker/test/`, `shared/test/` | Vitest. |
| `e2e/` | Playwright. Separate from `npm test`. |

## Checks

```bash
npm test
npm run typecheck
```

`npm test` does not call the production Worker or Rate My Professors. `npm run test:e2e` builds the extension and runs Playwright.

## Local development

```bash
npm run dev:extension
```

On macOS with Node 24, leave the watcher running. Enable Developer mode at
`chrome://extensions`, choose **Load unpacked**, and select `local-extension/`
once. Disable other copies while testing. The copy labeled **(Local)** rebuilds
and reloads when extension or shared files change. Refresh an open Banner page
when ready to pick up the new content script. The watcher never refreshes
registration forms for you.

## Chrome Web Store releases

CI runs type checks, unit tests and Chromium UI tests on pushes and pull
requests. Download the ZIP and dropdown screenshots from the Actions run.
For live Banner and Worker smoke tests, run `npm run test:e2e` locally.

To release, increase `version` in `extension/manifest.json`, merge to `main`,
then tag that commit with the matching version (for example `v0.1.3`) and
push the tag. CI submits the tested ZIP to the existing listing for publication
after Google review. Ordinary branch pushes only build and test.

The publish job uses GitHub OIDC and Google Workload Identity Federation.
Repository variables are `CWS_PROVIDER` (full provider resource name),
`CWS_SERVICE_ACCOUNT` (email linked to the publisher), and `CWS_PUBLISHER_ID`.

## Worker

```bash
npm run dev:worker
```

`npm run deploy:worker` publishes the Worker. That needs a Cloudflare account, and this repo does not run it for you. The Rate My Professors token is the Wrangler var `rmpToken`. It is not in the extension bundle and it is not committed. See the comment in `worker/wrangler.toml`.
