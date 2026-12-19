import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./extension-fixture";

const DISCLAIMER =
  "Unofficial. Not affiliated with St. John's University, Rate My Professors, or Ellucian.";
const SCREENSHOT_DIR = process.env.RSPR_SCREENSHOT_DIR ?? "";

function saveShot(projectName: string, name: string): string | null {
  if (!SCREENSHOT_DIR) return null;
  const dir = path.join(SCREENSHOT_DIR, projectName);
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.png`);
}

test("the popup is the white panel with one control", async ({
  page,
  popupUrl,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 360, height: 320 });
  await page.goto(popupUrl);
  await expect(page.locator("h1")).toHaveText("Red Storm Professor Ratings");
  await expect(page.locator(".rspr-mark")).toHaveCount(1);
  await expect(page.locator(".rspr-mark")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(page.locator(".rspr-mark")).toHaveCSS("width", "8px");
  await expect(page.locator(".rspr-mark")).toHaveCSS("height", "8px");
  const transform = await page
    .locator(".rspr-mark")
    .evaluate((element) => getComputedStyle(element).transform);
  expect(transform).not.toBe("none");
  await expect(page.locator("body")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
  await expect(page.locator("body")).toHaveCSS("color", "rgb(34, 34, 34)");
  await expect(page.locator("body")).toHaveCSS("width", "360px");
  await expect(page.locator("body")).toHaveCSS("box-shadow", "none");
  await expect(page.getByText(DISCLAIMER)).toBeVisible();
  await expect(page.locator("button, img")).toHaveCount(0);
  const label = page.locator("label.rspr-popup-toggle");
  await expect(label).toContainText("Show Ratings");
  const labelBox = await label.boundingBox();
  expect(labelBox?.height).toBeGreaterThanOrEqual(44);
  await expect(page.locator("input[type='checkbox']")).toHaveCSS(
    "background-color",
    "rgb(20, 130, 128)",
  );
  const links = page.locator("a");
  await expect(links).toHaveCount(1);
  await expect(links).toHaveText(["Privacy →"]);
  await expect(links).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(links).toHaveCSS("text-decoration-line", "none");
  const linkBox = await links.boundingBox();
  expect(linkBox?.height).toBeGreaterThanOrEqual(24);
  expect(errors).toEqual([]);

  const shotOn = saveShot(testInfo.project.name, "popup-on");
  if (shotOn) await page.screenshot({ path: shotOn, fullPage: true });
});

test("Show ratings stays off after a reload", async ({
  page,
  popupUrl,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 320 });
  await page.goto(popupUrl);
  const box = page.locator("#show-ratings");
  await expect(box).toBeChecked();
  await box.uncheck();
  const shotOff = saveShot(testInfo.project.name, "popup-off");
  if (shotOff) await page.screenshot({ path: shotOff, fullPage: true });
  await page.reload();
  await expect(box).not.toBeChecked();
  await box.check();
});

test("forced colors keep the popup diamond visible", async ({
  page,
  popupUrl,
}, testInfo) => {
  await page.setViewportSize({ width: 360, height: 320 });
  await page.goto(popupUrl);
  await page.emulateMedia({ forcedColors: "active" });
  const mark = page.locator(".rspr-mark");
  await expect(mark).toBeVisible();
  await expect(mark).toHaveCSS("width", "8px");
  const fill = await mark.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  expect(fill).not.toBe("rgba(0, 0, 0, 0)");

  const shotForced = saveShot(testInfo.project.name, "popup-forced-colors");
  if (shotForced) await page.screenshot({ path: shotForced, fullPage: true });
});

test("real loaded extension injects content script and paints Banner grid in both Chrome and Firefox", async ({
  context,
  page,
  popupUrl,
  browserName,
}, testInfo) => {
  // Verify extension storage & background messaging directly on Chromium;
  // on both Chromium and Firefox, verify the real installed extension injects into Banner :8103.
  if (browserName === "chromium") {
    await page.goto(popupUrl);
    const reply = await page.evaluate(async () => {
      const ext = chrome;
      const response: unknown = await ext.runtime.sendMessage({ items: [] });
      await ext.storage.local.set({ "rspr:e2e-check": 42 });
      const stored = await ext.storage.local.get(["rspr:e2e-check"]);
      await ext.storage.local.remove(["rspr:e2e-check"]);
      return {
        response,
        storedValue: stored["rspr:e2e-check"],
        hasSessionStorage: ext.storage.session !== undefined,
      };
    });
    expect(reply).toEqual({
      response: { cacheVersion: 1, results: {} },
      storedValue: 42,
      hasSessionStorage: true,
    });
  }

  await page.setViewportSize({ width: 1280, height: 800 });
  await context.route("https://reg-prod.stjohns.elluciancloud.com:8103/**", (route) => {
    void route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        body { margin: 0; font-family: Arial, sans-serif; font-size: 12px; color: #222; background: #f4f6f8; }
        .banner-top { background: #ba0c2f; color: #fff; padding: 10px 18px; font-weight: 700; font-size: 14px; }
        #searchResultsParent { margin: 16px 18px; background: #fff; border: 1px solid #cfd6dc; }
        table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: Arial, sans-serif; font-size: 12px; }
        table.grid th { background: #eef1f4; text-align: left; padding: 8px 10px; border-bottom: 1px solid #cfd6dc; }
        table.grid td { padding: 8px 10px; border-bottom: 1px solid #e6eaee; vertical-align: middle; }
        table.grid a.email { color: #000; text-decoration: underline; }
      </style></head><body>
        <div class="banner-top">St. John's University — Real Loaded Extension Check (${browserName})</div>
        <div id="searchResultsParent">
          <table class="grid" role="grid">
            <thead><tr>
              <th data-property="courseTitle">Title</th>
              <th data-property="subjectDescription">Subject Description</th>
              <th data-property="courseNumber">Course Number</th>
              <th data-property="instructor">Instructor</th>
              <th data-property="campus">Campus</th>
            </tr></thead>
            <tbody>
              <tr role="row" id="live-rated">
                <td data-property="courseTitle">DATA SECURITY &amp; CRYPTOGRAPHY</td>
                <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
                <td data-property="courseNumber">1185</td>
                <td data-property="instructor"><a class="email instructor-contact-link" href="mailto:redacted">Erald Troja</a> (Primary)<br></td>
                <td data-property="campus">Queens Campus</td>
              </tr>
              <tr role="row" id="live-unassigned">
                <td data-property="courseTitle">SOFTWARE APPLICATION</td>
                <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
                <td data-property="courseNumber">1102</td>
                <td data-property="instructor"></td>
                <td data-property="campus">Queens Campus</td>
              </tr>
            </tbody>
          </table>
        </div>
      </body></html>`,
    });
  });

  await page.goto(
    "https://reg-prod.stjohns.elluciancloud.com:8103/StudentRegistrationSsb/ssb/classSearch/classSearch",
  );
  // Real content script paints the instructor chip & fetches/caches via real background script/worker
  const chip = page.locator("#live-rated .rspr-chip");
  await expect(chip).toBeVisible({ timeout: 15_000 });
  // Wait for loading diamond to settle into either a score or a terminal status
  await expect(
    page.locator("#live-rated .rspr-score, #live-rated .rspr-plain"),
  ).toBeVisible({ timeout: 15_000 });

  // Unassigned row gets the Recent Professors trigger from the real content script
  const recentBtn = page.locator("#live-unassigned button.rspr-recent-btn");
  await expect(recentBtn).toBeVisible();
  await recentBtn.click();
  const panel = page.locator("#rspr-recent-panel");
  await expect(panel).toBeVisible();
  // Wait for panel to leave skeleton state (either real professors, empty, or error state)
  await expect(
    panel.locator(".rspr-recent-list, .rspr-recent-state"),
  ).toBeVisible({ timeout: 15_000 });

  const shotLive = saveShot(testInfo.project.name, "08-real-extension-live");
  if (shotLive) await page.screenshot({ path: shotLive });
});
