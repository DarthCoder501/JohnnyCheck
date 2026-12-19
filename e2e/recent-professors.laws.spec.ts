import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  CourseProfessorsRequest,
  CourseProfessorsResponse,
  RatedResult,
  RatingResult,
} from "../shared/src/contract";

const root = process.cwd();
const SCREENSHOT_DIR = process.env.RSPR_SCREENSHOT_DIR ?? "";

function saveShot(projectName: string, name: string): string | null {
  if (!SCREENSHOT_DIR) return null;
  const dir = path.join(SCREENSHOT_DIR, projectName);
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.png`);
}

function rated(
  legacyId: number,
  rmpName: string,
  quality: number,
  numRatings: number,
  match: RatedResult["match"] = "exact",
): RatedResult {
  return {
    status: "rated",
    match,
    reasons: match === "possible" ? ["nickname"] : ["initial"],
    legacyId,
    rmpName,
    department: "Computer Science",
    schoolName: "St. John's University - Jamaica/Queens",
    numRatings,
    quality,
    difficulty: 2.9,
    wouldTakeAgain: 86,
    ttlSeconds: 3600,
  };
}

const BANNER_STYLES = `
  body { margin: 0; font-family: Arial, sans-serif; font-size: 12px; color: #222; background: #f4f6f8; }
  .banner-top { background: #ba0c2f; color: #fff; padding: 10px 18px; font-weight: 700; font-size: 14px; }
  .banner-sub { background: #fff; border-bottom: 1px solid #d5dbe0; padding: 10px 18px; font-size: 13px; color: #333; }
  #searchResults { overflow: hidden; margin: 14px 18px; background: #fff; border: 1px solid #cfd6dc; border-radius: 3px; }
  #grid { overflow: hidden; }
  #searchResultsParent { overflow: auto; }
  table.grid { width: 100%; border-collapse: collapse; table-layout: fixed; font-family: Arial, sans-serif; font-size: 12px; }
  table.grid thead th { background: #eef1f4; color: #222; text-align: left; padding: 8px 10px; border-bottom: 1px solid #cfd6dc; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  table.grid tbody tr { height: 36px; border-bottom: 1px solid #e6eaee; }
  table.grid tbody tr:nth-child(even) { background: #fafbfc; }
  table.grid td { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 0 10px; vertical-align: middle; color: #222; }
  table.grid a.email, table.grid a.section-details-link { color: #000; text-decoration: underline; }

  /* Register for Classes plain-text results table */
  .class-registration-wrapper { margin: 14px 18px; display: flex; flex-direction: column; gap: 16px; }
  table.search-results-table, table.summary-table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #cfd6dc; font-size: 12px; }
  table.search-results-table th, table.summary-table th { background: #eef1f4; text-align: left; padding: 8px 10px; border-bottom: 1px solid #cfd6dc; }
  table.search-results-table td, table.summary-table td { padding: 8px 10px; border-bottom: 1px solid #e6eaee; vertical-align: middle; }
  .btn-add-section { padding: 4px 10px; background: #005596; color: #fff; border: 0; border-radius: 3px; font-size: 12px; cursor: pointer; }
`;

test("Browse Classes unassigned rows: dropdown UX, portal unclipping, score bands, loading, empty, error, and keyboard flow", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.setContent(`<!DOCTYPE html><html><head><style>${BANNER_STYLES}</style></head><body>
    <div class="banner-top">St. John's University — Browse Classes (Spring 2027)</div>
    <div class="banner-sub">Search Results — Computer Science &amp; Theology</div>
    <div id="searchResults"><div id="grid"><div id="searchResultsParent"><div class="ui-widget-content">
      <ssb-class-search-results><div class="class-search-results-grid">
        <table class="ui-widget grid resizable" role="grid">
          <colgroup>
            <col style="width: 22%"><col style="width: 19%"><col style="width: 9%"><col style="width: 8%">
            <col style="width: 24%"><col style="width: 18%">
          </colgroup>
          <thead><tr>
            <th data-property="courseTitle">Title</th>
            <th data-property="subjectDescription">Subject Description</th>
            <th data-property="courseNumber">Course Number</th>
            <th data-property="courseReferenceNumber">CRN</th>
            <th data-property="instructor">Instructor</th>
            <th data-property="campus">Campus</th>
          </tr></thead>
          <tbody>
            <tr role="row" id="row-rated">
              <td data-property="courseTitle"><a class="section-details-link" href="#">DATA SECURITY &amp; CRYPTOGRAPHY</a></td>
              <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
              <td data-property="courseNumber">1185</td>
              <td data-property="courseReferenceNumber">10940</td>
              <td data-property="instructor"><a class="email instructor-contact-link" href="mailto:redacted">Erald Troja</a> (Primary)<br></td>
              <td data-property="campus"> Queens Campus</td>
            </tr>
            <tr role="row" id="row-empty">
              <td data-property="courseTitle"><a class="section-details-link" href="#">SOFTWARE APPLICATION</a></td>
              <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
              <td data-property="courseNumber">1102</td>
              <td data-property="courseReferenceNumber">10946</td>
              <td data-property="instructor"></td>
              <td data-property="campus"> Queens Campus</td>
            </tr>
            <tr role="row" id="row-tba">
              <td data-property="courseTitle"><a class="section-details-link" href="#">PERSPECTIVES ON CHRISTIANITY</a></td>
              <td data-property="subjectDescription">THEOLOGY</td>
              <td data-property="courseNumber">1000</td>
              <td data-property="courseReferenceNumber">11974</td>
              <td data-property="instructor">TBA</td>
              <td data-property="campus"> Queens Campus</td>
            </tr>
            <tr role="row" id="row-empty-course">
              <td data-property="courseTitle"><a class="section-details-link" href="#">SPECIAL TOPICS IN AI</a></td>
              <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
              <td data-property="courseNumber">1199</td>
              <td data-property="courseReferenceNumber">10999</td>
              <td data-property="instructor"></td>
              <td data-property="campus">Online Learning</td>
            </tr>
            <tr role="row" id="row-error-course">
              <td data-property="courseTitle"><a class="section-details-link" href="#">CALCULUS I</a></td>
              <td data-property="subjectDescription">MATHEMATICS</td>
              <td data-property="courseNumber">1730</td>
              <td data-property="courseReferenceNumber">12001</td>
              <td data-property="instructor"></td>
              <td data-property="campus"> Queens Campus</td>
            </tr>
          </tbody>
        </table>
      </div></ssb-class-search-results>
    </div></div></div></div>
  </body></html>`);
  await page.addStyleTag({ path: path.join(root, "extension/content.css") });
  await page.addScriptTag({ path: path.join(root, "e2e/dist/chip-hook.js") });

  const fixtureData = {
    troja: rated(101, "Erald Troja", 4.7, 34),
    cus1102: {
      cacheVersion: 1,
      status: "ok",
      subjectCode: "CUS",
      courseTitle: "SOFTWARE APPLICATION",
      termsSearched: ["Spring 2027", "Fall 2026", "Spring 2026", "Fall 2025"],
      professors: [
        {
          name: "Geoffrey Norman Dick",
          terms: ["Spring 2027", "Fall 2026"],
          campus: "Queens Campus",
          ratingKey: "k-dick",
          rating: rated(4242, "Geoffrey Dick", 4.6, 28),
        },
        {
          name: "James E. Swike",
          terms: ["Spring 2026", "Fall 2025", "Spring 2025"],
          campus: "Online Learning",
          ratingKey: "k-swike",
          rating: rated(5151, "James Swike", 3.4, 12, "possible"),
        },
        {
          name: "Landon J Hurley",
          terms: ["Fall 2025"],
          campus: "Queens Campus",
          ratingKey: "k-hurley",
          rating: rated(6161, "Landon Hurley", 2.3, 9),
        },
        {
          name: "New Faculty Member",
          terms: ["Fall 2025"],
          campus: "Queens Campus",
          ratingKey: "k-new",
          rating: {
            status: "unrated",
            match: "exact",
            reasons: ["initial"],
            legacyId: 7171,
            rmpName: "New Faculty Member",
            department: "Computer Science",
            schoolName: "Queens",
            numRatings: 0,
            quality: null,
            difficulty: null,
            wouldTakeAgain: null,
            ttlSeconds: 3600,
          } satisfies RatingResult,
        },
        {
          name: "Adjunct Lecturer",
          terms: ["Spring 2025"],
          campus: "Queens Campus",
          ratingKey: "k-adj",
          rating: { status: "not_listed", ttlSeconds: 3600 } satisfies RatingResult,
        },
      ],
      totalCount: 5,
      ttlSeconds: 3600,
    } satisfies CourseProfessorsResponse,
  };

  await page.evaluate(({ troja, cus1102 }) => {
    const win = window as unknown as {
      runContentScript: (...args: unknown[]) => { applyReply: (r: unknown) => void };
      __resolveSlow?: () => void;
    };
    const session = win.runContentScript(
      document,
      "8103",
      window,
      undefined,
      undefined,
      (msg: { items: Array<{ key: string }> }) => {
        const results: Record<string, unknown> = {};
        for (const item of msg.items) results[item.key] = troja;
        setTimeout(() => session.applyReply({ cacheVersion: 1, results }), 20);
      },
      undefined,
      async (req: CourseProfessorsRequest): Promise<CourseProfessorsResponse> => {
        if (req.courseNumber === "1102") {
          return cus1102;
        }
        if (req.courseNumber === "1000") {
          await new Promise<void>((resolve) => {
            win.__resolveSlow = resolve;
          });
          return {
            cacheVersion: 1,
            status: "ok",
            subjectCode: "THE",
            courseTitle: "PERSPECTIVES ON CHRISTIANITY",
            termsSearched: ["Spring 2027", "Fall 2026"],
            professors: [],
            totalCount: 0,
            ttlSeconds: 3600,
          };
        }
        if (req.courseNumber === "1199") {
          return {
            cacheVersion: 1,
            status: "ok",
            subjectCode: "CUS",
            courseTitle: "SPECIAL TOPICS IN AI",
            termsSearched: ["Spring 2027", "Fall 2026", "Spring 2026", "Fall 2025"],
            professors: [],
            totalCount: 0,
            ttlSeconds: 3600,
          };
        }
        return {
          cacheVersion: 1,
          status: "unavailable",
          subjectCode: null,
          courseTitle: null,
          termsSearched: [],
          professors: [],
          totalCount: 0,
        };
      },
    );
  }, fixtureData);

  // Verify rated row has rating chip and NO recent-professors trigger
  await expect(page.locator("#row-rated .rspr-chip")).toContainText("4.7/5");
  await expect(page.locator("#row-rated button.rspr-recent-btn")).toHaveCount(0);

  // Verify unassigned rows have >= 24px trigger buttons (Fitts's Law)
  for (const id of ["row-empty", "row-tba", "row-empty-course", "row-error-course"]) {
    const btn = page.locator(`#${id} button.rspr-recent-btn`);
    await expect(btn).toBeVisible();
    const box = await btn.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(24);
  }

  // Screenshot 0: Browse Classes triggers before opening (empty + TBA rows)
  const shot0 = saveShot(testInfo.project.name, "00-browse-triggers");
  if (shot0) await page.screenshot({ path: shot0 });

  // Click CUS 1102 trigger -> verify title, unclipped portal box, score bands, links
  await page.locator("#row-empty button.rspr-recent-btn").click();
  const panel = page.locator("#rspr-recent-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".rspr-recent-title")).toHaveText(
    "CUS 1102 · Software Application",
  );
  await expect(panel.locator(".rspr-recent-subtitle")).toContainText(
    "Last 4 terms",
  );
  await expect(panel.locator("li.rspr-recent-item")).toHaveCount(5);

  // Panel is mounted outside #searchResults so overflow:hidden never clips it
  const panelBox = await panel.boundingBox();
  const tableBox = await page.locator("#searchResults").boundingBox();
  expect(panelBox).toBeTruthy();
  expect(tableBox).toBeTruthy();
  expect((panelBox?.height ?? 0)).toBeGreaterThan(200);
  expect((panelBox?.x ?? 0)).toBeGreaterThanOrEqual(12);
  expect((panelBox?.x ?? 0) + (panelBox?.width ?? 0)).toBeLessThanOrEqual(1268);

  // Score band colors (green / amber / red) + link semantics (all RMP links underlined)
  const grades = panel.locator(".rspr-grade");
  await expect(grades.nth(0)).toHaveCSS("color", "rgb(15, 107, 58)");
  await expect(grades.nth(1)).toHaveCSS("color", "rgb(122, 78, 0)");
  await expect(grades.nth(2)).toHaveCSS("color", "rgb(159, 29, 28)");
  await expect(panel.locator(".rspr-note")).toHaveText("Possible Match");
  await expect(panel.locator("a.rspr-score").first()).toHaveAttribute(
    "href",
    "https://www.ratemyprofessors.com/professor/4242",
  );
  await expect(panel.locator("a.rspr-score .rspr-meta").nth(3)).toHaveCSS(
    "text-decoration-line",
    "underline",
  );

  // Screenshot 1: Browse Classes with open dropdown
  const shot1 = saveShot(testInfo.project.name, "01-browse-dropdown-open");
  if (shot1) await page.screenshot({ path: shot1 });

  // Close panel via Escape before clicking rows beneath it
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // Screenshot 2: Loading skeleton state (Doherty Threshold < 400ms)
  await page.locator("#row-tba button.rspr-recent-btn").click();
  await expect(panel.locator(".rspr-recent-loading")).toBeVisible();
  await expect(panel.locator(".rspr-recent-title")).toContainText("1000");
  const shot2 = saveShot(testInfo.project.name, "02-browse-loading-skeleton");
  if (shot2) await page.screenshot({ path: shot2 });
  await page.evaluate(() => {
    (window as unknown as { __resolveSlow?: () => void }).__resolveSlow?.();
  });

  // Close via close button, then open empty state
  await panel.locator("button.rspr-recent-close").click();
  await expect(panel).toHaveCount(0);

  // Screenshot 3: Empty state
  await page.locator("#row-empty-course button.rspr-recent-btn").click();
  await expect(panel).toContainText("No recent professors found");
  const shot3 = saveShot(testInfo.project.name, "03-browse-empty-state");
  if (shot3) await page.screenshot({ path: shot3 });

  // Close by clicking outside, then open error state
  await page.locator(".banner-sub").click();
  await expect(panel).toHaveCount(0);

  // Screenshot 4: Error / retry state (Peak-End Rule)
  await page.locator("#row-error-course button.rspr-recent-btn").click();
  await expect(panel).toContainText("Couldn't load recent professors");
  await expect(panel.locator("button.rspr-recent-retry")).toBeVisible();
  const shot4 = saveShot(testInfo.project.name, "04-browse-error-state");
  if (shot4) await page.screenshot({ path: shot4 });

  // Escape closes and returns focus to trigger
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.locator("#row-error-course button.rspr-recent-btn")).toBeFocused();

  // Narrow viewport (768px) check
  await page.setViewportSize({ width: 768, height: 600 });
  await page.locator("#row-empty button.rspr-recent-btn").click();
  await expect(panel).toBeVisible();
  const narrowBox = await panel.boundingBox();
  expect((narrowBox?.x ?? 0)).toBeGreaterThanOrEqual(12);
  expect((narrowBox?.x ?? 0) + (narrowBox?.width ?? 0)).toBeLessThanOrEqual(756);
  const shot5 = saveShot(testInfo.project.name, "05-narrow-viewport-768");
  if (shot5) await page.screenshot({ path: shot5 });
});

test("Register for Classes plain-text table: dropdown works, summary stays untouched, and flips upward near bottom", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const fillerRows = Array.from({ length: 10 }, (_, idx) => `
    <tr>
      <td>THEOLOGY</td><td>${1010 + idx}</td><td>0</td><td>${13000 + idx}</td>
      <td>THEOLOGY SEMINAR ${idx + 1}</td><td>3</td>
      <td><span>Mark Kiley</span></td><td>Lecture</td><td>14 of 25 seats remain.</td>
      <td><button class="btn-add-section" type="button">Add</button></td>
    </tr>
  `).join("");

  await page.setContent(`<!DOCTYPE html><html><head><style>${BANNER_STYLES}</style></head><body>
    <div class="banner-top">St. John's University — Register for Classes (Spring 2027)</div>
    <div class="class-registration-wrapper">
      <table class="search-results-table">
        <thead><tr>
          <th>Subject</th><th>Course</th><th>Section</th><th>CRN</th>
          <th>Title</th><th>Credits</th><th>Instructor</th><th>Meeting</th><th>Status</th><th>Action</th>
        </tr></thead>
        <tbody>
          ${fillerRows}
          <tr id="reg-bottom-row">
            <td>COMPUTER SCIENCE - CCPS</td><td>1115</td><td>0</td><td>12846</td>
            <td>COMPUTER PROG FUN</td><td>3</td>
            <td></td>
            <td>Lecture</td><td>23 of 25 seats remain.</td>
            <td><button class="btn-add-section" type="button">Add</button></td>
          </tr>
        </tbody>
      </table>
      <table class="summary-table" role="grid">
        <thead><tr><th>Title</th><th>Course</th><th>Credits</th><th>Instructor</th><th>Status</th></tr></thead>
        <tbody><tr><td>DATA SECURITY &amp; CRYPTOGRAPHY</td><td>CUS 1185</td><td>3</td><td></td><td>Registered</td></tr></tbody>
      </table>
    </div>
  </body></html>`);
  await page.addStyleTag({ path: path.join(root, "extension/content.css") });
  await page.addScriptTag({ path: path.join(root, "e2e/dist/chip-hook.js") });

  await page.evaluate(({ kiley, debello, keshtkar }) => {
    const win = window as unknown as {
      runContentScript: (...args: unknown[]) => { applyReply: (r: unknown) => void };
    };
    const session = win.runContentScript(
      document,
      "8103",
      window,
      undefined,
      undefined,
      (msg: { items: Array<{ key: string }> }) => {
        const results: Record<string, unknown> = {};
        for (const item of msg.items) results[item.key] = kiley;
        setTimeout(() => session.applyReply({ cacheVersion: 1, results }), 10);
      },
      undefined,
      async (): Promise<CourseProfessorsResponse> => ({
        cacheVersion: 1,
        status: "ok",
        subjectCode: "CUS",
        courseTitle: "COMPUTER PROG FUN",
        termsSearched: ["Spring 2027", "Fall 2026", "Spring 2026", "Fall 2025"],
        professors: [
          {
            name: "Joan E. DeBello",
            terms: ["Spring 2027", "Fall 2026"],
            campus: "Queens Campus",
            ratingKey: "k-debello",
            rating: debello,
          },
          {
            name: "Fazel Keshtkar",
            terms: ["Spring 2026", "Fall 2025"],
            campus: "Queens Campus",
            ratingKey: "k-keshtkar",
            rating: keshtkar,
          },
        ],
        totalCount: 2,
        ttlSeconds: 3600,
      }),
    );
  }, {
    kiley: rated(200, "Mark Kiley", 4.2, 19),
    debello: rated(201, "Joan DeBello", 4.8, 52),
    keshtkar: rated(202, "Fazel Keshtkar", 3.7, 31),
  });

  // Summary table stays untouched
  await expect(page.locator(".summary-table button.rspr-recent-btn")).toHaveCount(0);

  // Scroll bottom unassigned row near the bottom of viewport and open dropdown
  const bottomBtn = page.locator("#reg-bottom-row button.rspr-recent-btn");
  await bottomBtn.scrollIntoViewIfNeeded();
  await bottomBtn.click();

  const panel = page.locator("#rspr-recent-panel");
  await expect(panel).toBeVisible();
  await expect(panel.locator(".rspr-recent-title")).toHaveText(
    "CUS 1115 · Computer Prog Fun",
  );
  await expect(panel).toContainText("Joan E. DeBello");
  await expect(panel).toContainText("4.8/5");
  await expect(panel).toContainText("Fazel Keshtkar");
  await expect(panel).toContainText("3.7/5");

  // Verify panel stayed completely inside viewport (flipped upward if near bottom!)
  const panelBox = await panel.boundingBox();
  expect(panelBox).toBeTruthy();
  expect((panelBox?.y ?? 0)).toBeGreaterThanOrEqual(8);
  expect((panelBox?.y ?? 0) + (panelBox?.height ?? 0)).toBeLessThanOrEqual(720);

  const shot6 = saveShot(testInfo.project.name, "06-register-flipped-upward");
  if (shot6) await page.screenshot({ path: shot6 });
});
