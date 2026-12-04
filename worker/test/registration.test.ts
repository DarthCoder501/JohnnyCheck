import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ID_HEADER, SCHOOL_IDS, TTL_SHORT_SECONDS } from "../../shared/src/contract";
import { localCacheKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import worker, { type Env } from "../src/index";
import { resetSurnameIsolate } from "../src/rmp";
import {
  CALENDAR_ROSTER,
  CALENDAR_STATE,
  PAGE_CRON,
  hashText,
  loadState,
  nyDate,
  parseRegistrationPage,
  saveState,
  shouldFetchRegistration,
  watchRegistration,
  type CalendarState,
} from "../src/registration";
import type { RatingsKv } from "../src/ratings";
import { runWarm } from "../src/warm";

const FIXTURE = readFileSync(
  join(process.cwd(), "worker/test/fixtures/registration-spring-2027.html"),
  "utf8",
);

const OCTOBER_5 = Date.parse("2026-10-05T15:00:00Z");
const NOVEMBER_10 = Date.parse("2026-11-10T15:00:00Z");
const NOVEMBER_29 = Date.parse("2026-11-29T15:00:00Z");
const DECEMBER_4 = Date.parse("2026-12-04T15:00:00Z");
const JANUARY_4 = Date.parse("2027-01-04T15:00:00Z");
const FEBRUARY_2 = Date.parse("2027-02-02T15:00:00Z");
const APRIL_6 = Date.parse("2027-04-06T15:00:00Z");

function memoryKv(): RatingsKv & { rows: Map<string, string>; puts: string[] } {
  const rows = new Map<string, string>();
  const puts: string[] = [];
  return {
    rows,
    puts,
    async get(key) {
      return rows.get(key) ?? null;
    },
    async put(key, value) {
      rows.set(key, value);
      puts.push(key);
    },
  };
}

function envFor(kv: RatingsKv): Env {
  return {
    cacheVersion: 1,
    rmpToken: "public-token",
    RATINGS: kv,
    RATE_LIMITS: { getByName: () => ({ check: async () => "ok" as const }) },
  };
}

function page(teacher: Record<string, unknown> | null) {
  return new Response(
    JSON.stringify({
      data: {
        search: {
          teachers: {
            edges: teacher === null ? [] : [{ node: teacher }],
            pageInfo: { hasNextPage: false, endCursor: null },
          },
        },
      },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function teacher(firstName: string, lastName: string, numRatings = 8) {
  return {
    legacyId: lastName === "Hale" ? 42 : 7,
    firstName,
    lastName,
    department: "History",
    numRatings,
    avgRating: numRatings === 0 ? null : 4.5,
    avgDifficulty: numRatings === 0 ? null : 3,
    wouldTakeAgainPercent: numRatings === 0 ? null : 80,
    school: { name: "St. John's University - Jamaica/Queens", legacyId: SCHOOL_IDS.queens },
  };
}

afterEach(() => {
  resetSurnameIsolate();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("registration page parse", () => {
  it("puts the Spring 2027 fixture dates in 2026 and none are future on Nov 29", () => {
    const parsed = parseRegistrationPage(FIXTURE);
    expect(parsed.dates.length).toBeGreaterThan(0);
    expect(parsed.dates.every((date) => date.day.startsWith("2026-"))).toBe(true);
    const today = nyDate(NOVEMBER_29);
    expect(parsed.dates.some((date) => date.day > today)).toBe(false);
    expect(parsed.dates.map((date) => date.day)).toContain("2026-10-28");
    expect(parsed.dates.map((date) => date.day)).toContain("2026-11-17");
  });

  it("reads a Spring 2028 October date as 2027 and drops a season mismatch", () => {
    const october = parseRegistrationPage(`
      <h2>Web Registration Dates Spring 2028</h2>
      <table><tr><td>Seniors</td><td>October 28</td></tr></table>
      <table><tr><td>Tobin</td><td>October 28</td></tr></table>
    `);
    expect(october.dates.map((date) => date.day)).toEqual(["2027-10-28", "2027-10-28"]);

    const march = `
      <h2>Web Registration Dates Spring 2028</h2>
      <table><tr><td>Seniors</td><td>March 2</td></tr></table>
      <table><tr><td>Tobin</td><td>March 4</td></tr></table>
    `;
    const mismatched = parseRegistrationPage(march);
    expect(mismatched.dates).toEqual([]);
    expect(mismatched.rawTables).toContain("March 2");
    expect(mismatched.rawTables).toContain("March 4");
  });

  it("hashes the two date tables and ignores text outside them", () => {
    const parsed = parseRegistrationPage(FIXTURE);
    expect(parsed.hash).toBe(hashText(parsed.rawTables));
    expect(parsed.rawTables).not.toContain("October 13, 2026");
    const edited = FIXTURE.replace("Withdrawal policy", "A different withdrawal policy");
    expect(parseRegistrationPage(edited).hash).toBe(parsed.hash);
  });
});

describe("registration watch", () => {
  it("fetches on the first October week and not outside the season", async () => {
    const kv = memoryKv();
    const calls: string[] = [];
    const fetchImpl = vi.fn(async () => new Response(FIXTURE, { status: 200 }));
    expect(shouldFetchRegistration(OCTOBER_5, null)).toBe(true);
    expect(shouldFetchRegistration(DECEMBER_4, null)).toBe(false);
    expect(shouldFetchRegistration(JANUARY_4, null)).toBe(false);
    expect(shouldFetchRegistration(APRIL_6, null)).toBe(false);
    expect(shouldFetchRegistration(FEBRUARY_2, null)).toBe(true);

    const first = await watchRegistration(kv, OCTOBER_5, async () => {
      calls.push("october");
      return fetchImpl();
    });
    expect(first).toEqual({ fetched: true, first: true });
    const stored = await loadState(kv);
    expect(stored?.due).toBe(false);
    expect(stored?.seenSpring).toBe(2026);

    calls.length = 0;
    await watchRegistration(kv, NOVEMBER_10, async () => {
      calls.push("november");
      return fetchImpl();
    });
    expect(calls).toEqual([]);

    await watchRegistration(kv, DECEMBER_4, async () => {
      calls.push("december");
      return fetchImpl();
    });
    await watchRegistration(kv, APRIL_6, async () => {
      calls.push("april");
      return fetchImpl();
    });
    expect(calls).toEqual([]);
    expect(shouldFetchRegistration(FEBRUARY_2, stored)).toBe(true);
  });

  it("sets due only when a changed hash is inside six days", async () => {
    const kv = memoryKv();
    const pageFor = (day: string) => `
      <h2>Web Registration Dates Spring 2027</h2>
      <table><tr><td>Seniors</td><td>October ${day}</td></tr></table>
      <table><tr><td>Tobin</td><td>October ${day}</td></tr></table>
    `;
    await watchRegistration(kv, OCTOBER_5, async () => new Response(pageFor("20"), { status: 200 }));
    expect((await loadState(kv))?.due).toBe(false);

    await saveState(kv, { ...(await loadState(kv))!, seenSpring: undefined });
    await watchRegistration(kv, OCTOBER_5, async () => new Response(pageFor("28"), { status: 200 }));
    expect((await loadState(kv))?.due).toBe(false);

    await saveState(kv, { ...(await loadState(kv))!, seenSpring: undefined });
    await watchRegistration(kv, OCTOBER_5, async () => new Response(pageFor("8"), { status: 200 }));
    const due = await loadState(kv);
    expect(due?.due).toBe(true);
    expect(due?.dates.some((date) => date.day === "2026-10-08")).toBe(true);
  });

  it("stores nothing when the registrar fetch fails and still serves ratings", async () => {
    const kv = memoryKv();
    await watchRegistration(kv, OCTOBER_5, async () => {
      throw new Error("down");
    });
    expect(await kv.get(CALENDAR_STATE)).toBeNull();
    const version = await worker.fetch(
      new Request("https://ratings.example/v1/version"),
      envFor(kv),
    );
    expect(version.status).toBe(200);
  });

  it("does not fetch in December from the scheduled handler", async () => {
    const kv = memoryKv();
    const fetchImpl = vi.fn(async () => {
      throw new Error("should not fetch");
    });
    vi.stubGlobal("fetch", fetchImpl);
    await worker.scheduled(
      { cron: PAGE_CRON, scheduledTime: DECEMBER_4, noRetry() {} },
      envFor(kv),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await kv.get(CALENDAR_STATE)).toBeNull();
  });
});

describe("registration warm", () => {
  it("writes a History Queens key and the next ratings call does not search again", async () => {
    const kv = memoryKv();
    const name = parseInstructor("Joan Hale");
    expect(name).not.toBeNull();
    const key = localCacheKey(1, "Queens Campus", "History - HIS", name!);
    expect(key).toBe("r1:842:history:hale:joan:_");
    expect(key).not.toContain("mathematics");
    await saveState(kv, {
      hash: "abc",
      dates: [{ label: "Seniors", day: "2026-10-28" }],
      due: true,
      cursor: 0,
      writesDay: nyDate(OCTOBER_5),
      writes: 0,
    });
    await kv.put(
      CALENDAR_ROSTER,
      JSON.stringify([{ name: "Joan Hale", campus: "Queens Campus", subject: "History - HIS" }]),
    );
    const fetchImpl = vi.fn(async () => page(teacher("Joan", "Hale")));
    vi.stubGlobal("fetch", fetchImpl);
    vi.useFakeTimers();
    vi.setSystemTime(OCTOBER_5);
    await runWarm(envFor(kv), OCTOBER_5);
    expect(kv.rows.get(key)).toContain("rated");
    const calls = fetchImpl.mock.calls.length;
    const response = await worker.fetch(
      new Request("https://ratings.example/v1/ratings", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [CLIENT_ID_HEADER]: "11111111-1111-4111-8111-111111111111",
        },
        body: JSON.stringify({
          items: [{ key: "row", name: "Joan Hale", campus: "Queens Campus", subject: "History - HIS" }],
        }),
      }),
      envFor(kv),
    );
    expect(response.status).toBe(200);
    expect(fetchImpl.mock.calls.length).toBe(calls);
  });

  it("stores unrated for 24 hours, skips not_listed, and holds the cursor on unavailable", async () => {
    const kv = memoryKv();
    await saveState(kv, {
      hash: "abc",
      dates: [],
      due: true,
      cursor: 0,
      writesDay: nyDate(OCTOBER_5),
      writes: 0,
    });
    await kv.put(
      CALENDAR_ROSTER,
      JSON.stringify([
        { name: "Joan Hale", campus: "Queens Campus", subject: "History" },
        { name: "Nobody Zzz", campus: "Queens Campus", subject: "History" },
      ]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => page(teacher("Joan", "Hale", 0))),
    );
    await runWarm(envFor(kv), OCTOBER_5);
    const stored = [...kv.rows.keys()].filter((key) => key.startsWith("r"));
    expect(stored).toHaveLength(1);
    expect(kv.rows.get(stored[0]!)).toContain("unrated");
    expect(JSON.parse(kv.rows.get(stored[0]!) as string).result.ttlSeconds).toBe(
      TTL_SHORT_SECONDS,
    );
    expect((await loadState(kv))?.cursor).toBe(0);

    vi.stubGlobal("fetch", vi.fn(async () => page(null)));
    await saveState(kv, { ...(await loadState(kv))!, cursor: 1, writes: 0 });
    await runWarm(envFor(kv), OCTOBER_5);
    expect([...kv.rows.keys()].filter((key) => key.startsWith("r"))).toHaveLength(1);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 500 })),
    );
    await saveState(kv, { ...(await loadState(kv))!, cursor: 1 });
    await runWarm(envFor(kv), OCTOBER_5);
    expect((await loadState(kv))?.cursor).toBe(1);
  });

  it("stops at the daily write cap and continues the next day", async () => {
    const kv = memoryKv();
    const day = nyDate(OCTOBER_5);
    const next = nyDate(Date.parse("2026-10-06T15:00:00Z"));
    await saveState(kv, {
      hash: "abc",
      dates: [],
      due: true,
      cursor: 0,
      writesDay: day,
      writes: 0,
    });
    await kv.put(
      CALENDAR_ROSTER,
      JSON.stringify([
        { name: "Joan Hale", campus: "Queens Campus", subject: "History" },
        { name: "Ann Smith", campus: "Queens Campus", subject: "History" },
      ]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as {
          variables: { query: { text: string } };
        };
        const text = body.variables.query.text.toLowerCase();
        if (text.includes("hale")) return page(teacher("Joan", "Hale"));
        if (text.includes("smith")) return page(teacher("Ann", "Smith"));
        return page(null);
      }),
    );
    await runWarm(envFor(kv), OCTOBER_5, 1);
    expect((await loadState(kv))?.cursor).toBe(1);
    expect((await loadState(kv))?.writes).toBe(1);
    const keys = new Set([...kv.rows.keys()].filter((key) => key.startsWith("r")));
    await runWarm(envFor(kv), OCTOBER_5, 1);
    expect([...kv.rows.keys()].filter((key) => key.startsWith("r"))).toHaveLength(keys.size);
    await runWarm(envFor(kv), Date.parse("2026-10-06T15:00:00Z"), 1);
    expect((await loadState(kv))?.writesDay).toBe(next);
    expect([...kv.rows.keys()].filter((key) => key.startsWith("r"))).toHaveLength(2);
  });

  it("leaves the due flag set and writes no rating when the roster is missing", async () => {
    const kv = memoryKv();
    await saveState(kv, {
      hash: "abc",
      dates: [{ label: "Seniors", day: "2026-10-08" }],
      due: true,
      cursor: 0,
      writesDay: nyDate(OCTOBER_5),
      writes: 0,
    });
    vi.stubGlobal("fetch", vi.fn(async () => page(teacher("Joan", "Hale"))));
    await runWarm(envFor(kv), OCTOBER_5);
    expect((await loadState(kv))?.due).toBe(true);
    expect([...kv.rows.keys()].some((key) => key.startsWith("r"))).toBe(false);
  });

  it("lists one weekly cron in the worker config", () => {
    const toml = readFileSync(join(process.cwd(), "worker/wrangler.toml"), "utf8");
    expect(toml).toContain(`crons = ["${PAGE_CRON}"]`);
    expect(toml.match(/crons/g)).toHaveLength(1);
  });
});
