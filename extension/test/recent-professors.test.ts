import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import {
  STORAGE_KEYS,
  type CourseProfessorsRequest,
  type CourseProfessorsResponse,
  type RatedResult,
} from "../../shared/src/contract";
import { courseCacheKey, localCacheKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import { runContentScript, type SyncListen } from "../src/content-script";
import { formatDisplayText } from "../src/recent-professors";
import {
  COURSE_PROFESSORS_ENDPOINT,
  checkVersion,
  fetchCourseProfessors,
  type Area,
} from "../src/service-worker";

function rated(name: string, quality = 4.6, numRatings = 28): RatedResult {
  return {
    status: "rated",
    match: "exact",
    reasons: ["initial"],
    legacyId: 4242,
    rmpName: name,
    department: "Computer Science",
    schoolName: "Queens",
    numRatings,
    quality,
    difficulty: null,
    wouldTakeAgain: null,
    ttlSeconds: 3600,
  };
}

function memoryArea(
  initial: { [key: string]: unknown } = {},
): Area & { values: { [key: string]: unknown } } {
  const values = { ...initial };
  return {
    values,
    get: (key) => {
      if (key === null) return Promise.resolve({ ...values });
      if (Array.isArray(key)) {
        const out: { [k: string]: unknown } = {};
        for (const k of key) if (k in values) out[k] = values[k];
        return Promise.resolve(out);
      }
      return Promise.resolve(key in values ? { [key]: values[key] } : {});
    },
    set: (items) => {
      Object.assign(values, items);
      return Promise.resolve();
    },
    remove: (keys) => {
      for (const key of keys) delete values[key];
      return Promise.resolve();
    },
  };
}

function localAdapter(store: ReturnType<typeof memoryArea>) {
  return {
    get: (keys: readonly string[]) => {
      const out: { [k: string]: unknown } = {};
      for (const k of keys) if (k in store.values) out[k] = store.values[k];
      return Promise.resolve(out);
    },
    set: (items: { [k: string]: unknown }) => {
      Object.assign(store.values, items);
      return Promise.resolve();
    },
  };
}

function browseHtml(rowsHtml: string): string {
  return `<div id="searchResultsParent"><div class="ui-widget-content"><ssb-class-search-results><div class="class-search-results-grid"><table class="ui-widget grid resizable" role="grid"><thead><tr>
    <th data-property="courseTitle">Title</th>
    <th data-property="subjectDescription">Subject Description</th>
    <th data-property="courseNumber">Course Number</th>
    <th data-property="instructor">Instructor</th>
    <th data-property="campus">Campus</th>
  </tr></thead><tbody>${rowsHtml}</tbody></table></div></ssb-class-search-results></div></div>`;
}

function mount(html: string): Window {
  const win = new Window({
    url: "https://reg-prod.stjohns.elluciancloud.com:8103/StudentRegistrationSsb/ssb/classSearch/classSearch",
  });
  win.document.body.innerHTML = html;
  return win;
}

describe("formatDisplayText", () => {
  it("converts ALL-CAPS Banner titles cleanly while preserving acronyms and mixed case", () => {
    expect(formatDisplayText("SOFTWARE APPLICATION")).toBe("Software Application");
    expect(formatDisplayText("DATA SECURITY &amp; CRYPTOGRAPHY")).toBe(
      "Data Security & Cryptography",
    );
    expect(formatDisplayText("INTRO TO SQL II")).toBe("Intro to SQL II");
    expect(formatDisplayText("Already Mixed Case")).toBe("Already Mixed Case");
  });
});

describe("recent professors dropdown on Browse and Register pages", () => {
  it("mounts triggers on empty/TBA rows in Browse Classes, loads recent professors and ratings, and closes via Escape", async () => {
    const win = mount(
      browseHtml(`
        <tr role="row">
          <td data-property="courseTitle"><a class="section-details-link" href="#">SOFTWARE APPLICATION</a><br><span>CUS 1102 - 11816</span></td>
          <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
          <td data-property="courseNumber">1102</td>
          <td data-property="instructor"></td>
          <td data-property="campus"> Queens Campus</td>
        </tr>
        <tr role="row">
          <td data-property="courseTitle"><a class="section-details-link" href="#">THEOLOGY INTRO</a></td>
          <td data-property="subjectDescription">THEOLOGY</td>
          <td data-property="courseNumber">1000</td>
          <td data-property="instructor">TBA</td>
          <td data-property="campus"> Queens Campus</td>
        </tr>
        <tr role="row">
          <td data-property="courseTitle"><a class="section-details-link" href="#">ALGORITHMS</a></td>
          <td data-property="subjectDescription">COMPUTER SCIENCE - CCPS</td>
          <td data-property="courseNumber">1126</td>
          <td data-property="instructor"><a class="email instructor-contact-link" href="mailto:x@example.edu">Joan E. DeBello</a> (Primary)<br></td>
          <td data-property="campus"> Queens Campus</td>
        </tr>
      `),
    );

    const store = memoryArea();
    const parsedSwike = parseInstructor("James E. Swike");
    if (parsedSwike === null) throw new Error("parse failed");
    const swikeKey = localCacheKey(
      1,
      "Online Learning",
      "COMPUTER SCIENCE - CCPS",
      parsedSwike,
    );

    const deliverCourse = vi.fn(
      async (_req: CourseProfessorsRequest): Promise<CourseProfessorsResponse> => ({
        cacheVersion: 1,
        status: "ok",
        subjectCode: "CUS",
        courseTitle: "SOFTWARE APPLICATION",
        termsSearched: ["Spring 2027", "Fall 2026", "Spring 2026"],
        professors: [
          {
            name: "Geoffrey Norman Dick",
            terms: ["Spring 2027", "Fall 2026"],
            campus: "Queens Campus",
            ratingKey: "r1:842:computer-science:dick:geoffrey:norman",
            rating: rated("Geoffrey Dick", 4.6, 28),
          },
          {
            name: "James E. Swike",
            terms: ["Spring 2026"],
            campus: "Online Learning",
            ratingKey: swikeKey,
            rating: null,
          },
        ],
        totalCount: 2,
        ttlSeconds: 3600,
      }),
    );

    const deliverRatings = vi.fn(async () => ({
      cacheVersion: 1,
      results: {
        [swikeKey]: rated("James Swike", 3.4, 9),
      },
    }));

    runContentScript(
      win.document,
      "8103",
      undefined,
      undefined,
      localAdapter(store),
      undefined,
      undefined,
      deliverCourse,
      deliverRatings,
    );
    await win.happyDOM.waitUntilComplete();

    const triggers = win.document.querySelectorAll("button.rspr-recent-btn");
    expect(triggers).toHaveLength(2);
    // Named row has no recent-professors trigger
    const rows = win.document.querySelectorAll("tbody tr");
    expect(rows[2]?.querySelector("button.rspr-recent-btn")).toBeNull();
    // Lazy: zero course requests until clicked
    expect(deliverCourse).not.toHaveBeenCalled();

    // Click first unassigned row trigger
    (triggers[0] as unknown as HTMLElement).click();
    await win.happyDOM.waitUntilComplete();

    const panel = win.document.getElementById("rspr-recent-panel");
    expect(panel).not.toBeNull();
    expect(panel?.querySelector(".rspr-recent-title")?.textContent).toBe(
      "CUS 1102 · Software Application",
    );
    expect(panel?.textContent).toContain("Geoffrey Norman Dick");
    expect(panel?.textContent).toContain("4.6/5");
    expect(panel?.textContent).toContain("James E. Swike");
    expect(panel?.textContent).toContain("3.4/5");
    expect(deliverCourse).toHaveBeenCalledTimes(1);
    expect(deliverRatings).toHaveBeenCalledTimes(1);

    // Cached in local storage: closing and reopening hits local cache with 0 new worker calls
    win.document.dispatchEvent(
      new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(win.document.getElementById("rspr-recent-panel")).toBeNull();

    (triggers[0] as unknown as HTMLElement).click();
    await win.happyDOM.waitUntilComplete();
    expect(win.document.getElementById("rspr-recent-panel")).not.toBeNull();
    expect(deliverCourse).toHaveBeenCalledTimes(1);
  });

  it("works on Register for Classes plain-text table and closes panel when extension toggles off", async () => {
    const win = mount(`<div class="class-registration-wrapper">
      <table class="search-results-table">
        <thead><tr>
          <th>Subject</th><th>Course</th><th>Section</th><th>CRN</th>
          <th>Title</th><th>Credits</th><th>Instructor</th><th>Status</th><th></th>
        </tr></thead>
        <tbody>
          <tr>
            <td>COMPUTER SCIENCE - CCPS</td><td>1115</td><td>0</td><td>12846</td>
            <td>COMPUTER PROG FUN</td><td>3</td>
            <td></td>
            <td>23 of 25 seats remain.</td>
            <td><button class="btn-add-section" type="button">Add</button></td>
          </tr>
        </tbody>
      </table>
      <table class="summary-table" role="grid">
        <thead><tr><th>Title</th><th>Course</th><th>Instructor</th></tr></thead>
        <tbody><tr><td>DATA SECURITY</td><td>CUS 1185</td><td></td></tr></tbody>
      </table>
    </div>`);

    const listeners: Array<
      (changes: { [k: string]: { newValue?: unknown } }, area: string) => void
    > = [];
    const sync: SyncListen = {
      get: () => Promise.resolve({ [STORAGE_KEYS.enabled]: true }),
      onChanged: {
        addListener(fn) {
          listeners.push(fn);
        },
      },
    };
    const deliverCourse = vi.fn(async (): Promise<CourseProfessorsResponse> => ({
      cacheVersion: 1,
      status: "ok",
      subjectCode: "CUS",
      courseTitle: "COMPUTER PROG FUN",
      termsSearched: ["Spring 2027"],
      professors: [],
      totalCount: 0,
      ttlSeconds: 3600,
    }));

    runContentScript(
      win.document,
      "8103",
      undefined,
      sync,
      undefined,
      undefined,
      undefined,
      deliverCourse,
    );
    await win.happyDOM.waitUntilComplete();

    const trigger = win.document.querySelector(
      ".search-results-table button.rspr-recent-btn",
    ) as unknown as HTMLElement | null;
    expect(trigger).not.toBeNull();
    expect(
      win.document.querySelector(".summary-table button.rspr-recent-btn"),
    ).toBeNull();

    trigger?.click();
    await win.happyDOM.waitUntilComplete();
    const panel = win.document.getElementById("rspr-recent-panel");
    expect(panel?.textContent).toContain("CUS 1115 · Computer Prog Fun");
    expect(panel?.textContent).toContain("No recent professors found");

    // Toggle extension off -> closes panel & removes triggers
    listeners[0]?.({ [STORAGE_KEYS.enabled]: { newValue: false } }, "sync");
    expect(win.document.getElementById("rspr-recent-panel")).toBeNull();
    expect(win.document.querySelectorAll("button.rspr-recent-btn")).toHaveLength(0);
  });

  it("shows error recovery state with retry button when worker is unavailable", async () => {
    const win = mount(
      browseHtml(`
        <tr role="row">
          <td data-property="courseTitle"><a class="section-details-link" href="#">CALCULUS I</a></td>
          <td data-property="subjectDescription">MATHEMATICS</td>
          <td data-property="courseNumber">1730</td>
          <td data-property="instructor"></td>
          <td data-property="campus">Queens Campus</td>
        </tr>
      `),
    );

    let attempt = 0;
    const deliverCourse = vi.fn(async (): Promise<CourseProfessorsResponse> => {
      attempt += 1;
      if (attempt === 1) {
        return {
          cacheVersion: 1,
          status: "unavailable",
          subjectCode: null,
          courseTitle: null,
          termsSearched: [],
          professors: [],
          totalCount: 0,
        };
      }
      return {
        cacheVersion: 1,
        status: "ok",
        subjectCode: "MTH",
        courseTitle: "CALCULUS I",
        termsSearched: ["Fall 2026"],
        professors: [
          {
            name: "Jane Doe",
            terms: ["Fall 2026"],
            campus: "Queens Campus",
            ratingKey: "",
            rating: { status: "not_listed", ttlSeconds: 3600 },
          },
        ],
        totalCount: 1,
        ttlSeconds: 3600,
      };
    });

    runContentScript(
      win.document,
      "8103",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      deliverCourse,
    );
    await win.happyDOM.waitUntilComplete();

    (
      win.document.querySelector(
        "button.rspr-recent-btn",
      ) as unknown as HTMLElement | null
    )?.click();
    await win.happyDOM.waitUntilComplete();
    expect(win.document.getElementById("rspr-recent-panel")?.textContent).toContain(
      "Couldn't load recent professors",
    );

    (
      win.document.querySelector(
        "button.rspr-recent-retry",
      ) as unknown as HTMLElement | null
    )?.click();
    await win.happyDOM.waitUntilComplete();
    expect(win.document.getElementById("rspr-recent-panel")?.textContent).toContain(
      "Jane Doe",
    );
    expect(deliverCourse).toHaveBeenCalledTimes(2);
  });
});

describe("service worker course-professors client and version flush", () => {
  it("deduplicates in-flight course requests and flushes both r* and c* keys on version bump", async () => {
    const local = memoryArea({
      [STORAGE_KEYS.cacheVersion]: 1,
      [STORAGE_KEYS.enabled]: true,
      [courseCacheKey(1, "COMPUTER SCIENCE - CCPS", "1102")]: {
        response: {
          cacheVersion: 1,
          status: "ok",
          subjectCode: "CUS",
          courseTitle: null,
          termsSearched: [],
          professors: [],
          totalCount: 0,
        },
        expiresAt: Date.now() + 60_000,
      },
    });
    const session = memoryArea();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === COURSE_PROFESSORS_ENDPOINT) {
        return Response.json({
          cacheVersion: 1,
          status: "ok",
          subjectCode: "CUS",
          courseTitle: "SOFTWARE APPLICATION",
          termsSearched: ["Spring 2027"],
          professors: [],
          totalCount: 0,
          ttlSeconds: 3600,
        });
      }
      return Response.json({ cacheVersion: 2 });
    });

    const req: CourseProfessorsRequest = {
      subject: "COMPUTER SCIENCE - CCPS",
      courseNumber: "1102",
      campus: "Queens Campus",
    };
    const [a, b] = await Promise.all([
      fetchCourseProfessors(req, local, session, fetchMock as unknown as typeof fetch),
      fetchCourseProfessors(req, local, session, fetchMock as unknown as typeof fetch),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(a.subjectCode).toBe("CUS");
    expect(b.subjectCode).toBe("CUS");

    await checkVersion(
      local,
      session,
      fetchMock as unknown as typeof fetch,
      Date.now(),
    );
    expect(
      local.values[courseCacheKey(1, "COMPUTER SCIENCE - CCPS", "1102")],
    ).toBeUndefined();
    expect(local.values[STORAGE_KEYS.cacheVersion]).toBe(2);
    expect(local.values[STORAGE_KEYS.enabled]).toBe(true);
  });
});
