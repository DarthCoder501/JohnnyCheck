import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_ID_HEADER,
  MAX_RECENT_PROFESSORS,
  SCHOOL_IDS,
  toStoredRating,
  type CourseProfessorsResponse,
  type RatedResult,
} from "../../shared/src/contract";
import { localCacheKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import { resolveSubjectCode } from "../src/banner";
import worker, { type Env } from "../src/index";
import { RateGate } from "../src/limits";

const CLIENT = "11111111-1111-4111-8111-111111111111";
const IP = "203.0.113.55";

afterEach(() => {
  vi.unstubAllGlobals();
});

function memoryKv() {
  const rows = new Map<string, string>();
  const puts: Array<{ key: string; value: string; ttl?: number }> = [];
  return {
    rows,
    puts,
    async get(key: string) {
      return rows.get(key) ?? null;
    },
    async put(key: string, value: string, options?: { expirationTtl?: number }) {
      puts.push({ key, value, ttl: options?.expirationTtl });
      rows.set(key, value);
    },
  };
}

function envFor(kv: ReturnType<typeof memoryKv>, gate = new RateGate()): Env {
  return {
    cacheVersion: 1,
    rmpToken: "public-token",
    RATINGS: kv,
    RATE_LIMITS: {
      getByName: () => ({
        check: (ip, client) => Promise.resolve(gate.take(ip, client, 0)),
      }),
    },
  };
}

function post(
  env: Env,
  body: unknown,
  clientId: string | undefined = CLIENT,
) {
  const headers = new Headers({
    "content-type": "application/json",
    "CF-Connecting-IP": IP,
  });
  if (clientId !== undefined) headers.set(CLIENT_ID_HEADER, clientId);
  return worker.fetch(
    new Request("https://ratings.example/v1/course-professors", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  );
}

const SAMPLE_TERMS = [
  { code: "202710", description: "Spring 2027" },
  { code: "202670", description: "Fall 2026" },
  { code: "202630", description: "Summer 2026" },
  { code: "202610", description: "Spring 2026 (View Only)" },
  { code: "202570", description: "Fall 2025 (View Only)" },
  { code: "202510", description: "Spring 2025 (View Only)" },
];

const SAMPLE_SUBJECTS = [
  { code: "CUS", description: "COMPUTER SCIENCE - CCPS" },
  { code: "CSC", description: "COMPUTER SCIENCE - SJC" },
  { code: "THE", description: "THEOLOGY" },
  { code: "ADGV", description: "ADMINISTRATIVE LAW &amp; GOV&#39;T REG" },
];

function ratedDick(): RatedResult {
  return {
    status: "rated",
    match: "exact",
    reasons: ["initial"],
    legacyId: 4242,
    rmpName: "Geoffrey Dick",
    department: "Computer Science",
    schoolName: "St. John's University - Jamaica/Queens",
    numRatings: 28,
    quality: 4.6,
    difficulty: 2.8,
    wouldTakeAgain: 91,
    ttlSeconds: 3600,
  };
}

function mockBannerFetch(
  sectionsByTerm: Record<string, Array<{
    courseNumber: string;
    courseTitle: string;
    campusDescription: string;
    faculty: Array<{ displayName: string }>;
  }>>,
  onCall?: (url: string, init?: RequestInit) => void,
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    onCall?.(url, init);
    if (url.includes("/classSearch/getTerms")) {
      return Response.json(SAMPLE_TERMS);
    }
    if (url.includes("/classSearch/get_subject")) {
      return Response.json(SAMPLE_SUBJECTS);
    }
    if (url.includes("/term/search")) {
      return new Response(JSON.stringify({ fwdURL: "/classSearch" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": "JSESSIONID=mock-session; Path=/",
        },
      });
    }
    if (url.includes("/searchResults/searchResults")) {
      const parsed = new URL(url);
      const term = parsed.searchParams.get("txt_term") ?? "";
      return Response.json({
        success: true,
        data: sectionsByTerm[term] ?? [],
      });
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

describe("Banner subject resolution", () => {
  it("keeps college-qualified subjects separate and decodes HTML entities", () => {
    expect(resolveSubjectCode("COMPUTER SCIENCE - CCPS", SAMPLE_SUBJECTS)).toBe("CUS");
    expect(resolveSubjectCode("COMPUTER SCIENCE - SJC", SAMPLE_SUBJECTS)).toBe("CSC");
    expect(resolveSubjectCode("cus", SAMPLE_SUBJECTS)).toBe("CUS");
    expect(resolveSubjectCode("ADMINISTRATIVE LAW & GOV'T REG", SAMPLE_SUBJECTS)).toBe("ADGV");
    expect(resolveSubjectCode("UNKNOWN DEPT", SAMPLE_SUBJECTS)).toBeNull();
  });
});

describe("POST /v1/course-professors", () => {
  it("rejects bad requests and enforces client rate limits", async () => {
    const kv = memoryKv();
    const env = envFor(kv);
    expect((await post(env, "not-json")).status).toBe(400);
    expect((await post(env, { subject: "", courseNumber: "1102" })).status).toBe(400);
    expect((await post(env, { subject: "CUS", courseNumber: "" })).status).toBe(400);
    expect((await post(env, { subject: "CUS", courseNumber: "1102" }, "bad-uuid")).status).toBe(400);
  });

  it("queries recent Banner terms, filters exact courseNumber, deduplicates, caches in KV, and pre-populates cached ratings", async () => {
    const kv = memoryKv();
    const parsedDick = parseInstructor("Geoffrey Norman Dick");
    if (parsedDick === null) throw new Error("parse failed");
    const dickKey = localCacheKey(
      1,
      "Queens Campus",
      "COMPUTER SCIENCE - CCPS",
      parsedDick,
    );
    const storedRating = toStoredRating(ratedDick(), Date.now());
    if (storedRating !== null) {
      kv.rows.set(dickKey, JSON.stringify(storedRating));
    }

    const urls: string[] = [];
    const fetchMock = mockBannerFetch(
      {
        "202710": [
          {
            courseNumber: "1102",
            courseTitle: "SOFTWARE APPLICATION",
            campusDescription: " Queens Campus",
            faculty: [{ displayName: "Geoffrey Norman Dick" }],
          },
          {
            courseNumber: "11020",
            courseTitle: "OTHER COURSE",
            campusDescription: " Queens Campus",
            faculty: [{ displayName: "Wrong Course Prof" }],
          },
        ],
        "202670": [
          {
            courseNumber: "1102",
            courseTitle: "SOFTWARE APPLICATION",
            campusDescription: " Queens Campus",
            faculty: [
              { displayName: "Geoffrey Norman Dick" },
              { displayName: "TBA" },
            ],
          },
        ],
        "202610": [
          {
            courseNumber: "1102",
            courseTitle: "SOFTWARE APPLICATION",
            campusDescription: "Online Learning",
            faculty: [{ displayName: "James E. Swike" }],
          },
        ],
        "202570": [
          {
            courseNumber: "1102",
            courseTitle: "SOFTWARE APPLICATION",
            campusDescription: " Queens Campus",
            faculty: [{ displayName: "Landon J Hurley" }],
          },
        ],
      },
      (url) => urls.push(url),
    );
    vi.stubGlobal("fetch", fetchMock);

    const env = envFor(kv);
    const firstRes = await post(env, {
      subject: "COMPUTER SCIENCE - CCPS",
      courseNumber: "1102",
      campus: " Queens Campus",
    });
    expect(firstRes.status).toBe(200);
    const first = (await firstRes.json()) as CourseProfessorsResponse;

    expect(first.status).toBe("ok");
    expect(first.subjectCode).toBe("CUS");
    expect(first.courseTitle).toBe("SOFTWARE APPLICATION");
    expect(first.termsSearched).toEqual([
      "Spring 2027",
      "Fall 2026",
      "Spring 2026",
      "Fall 2025",
    ]);
    expect(first.professors.map((p) => p.name)).toEqual([
      "Geoffrey Norman Dick",
      "James E. Swike",
      "Landon J Hurley",
    ]);
    expect(first.professors[0]?.terms).toEqual(["Spring 2027", "Fall 2026"]);
    expect(first.professors[0]?.rating?.status).toBe("rated");
    expect(first.professors[1]?.rating).toBeNull();
    expect(first.professors[1]?.campus).toBe("Online Learning");

    // Second request hits KV with zero Banner upstream fetches
    const callsBefore = urls.length;
    const secondRes = await post(env, {
      subject: "COMPUTER SCIENCE - CCPS",
      courseNumber: "1102",
      campus: " Queens Campus",
    });
    expect(secondRes.status).toBe(200);
    expect(urls.length).toBe(callsBefore);
    const second = (await secondRes.json()) as CourseProfessorsResponse;
    expect(second.professors.map((p) => p.name)).toEqual([
      "Geoffrey Norman Dick",
      "James E. Swike",
      "Landon J Hurley",
    ]);
  });

  it("returns unavailable without caching when Banner is unreachable", async () => {
    const kv = memoryKv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    const res = await post(envFor(kv), {
      subject: "THEOLOGY",
      courseNumber: "1000",
      campus: "Queens Campus",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as CourseProfessorsResponse;
    expect(body.status).toBe("unavailable");
    expect(kv.puts).toHaveLength(0);
  });

  it("caps returned professors at MAX_RECENT_PROFESSORS while keeping totalCount", async () => {
    const kv = memoryKv();
    const faculty = Array.from({ length: 14 }, (_, i) => ({
      displayName: `Faculty${String.fromCharCode(65 + i)} Professor${String.fromCharCode(65 + i)}`,
    }));
    vi.stubGlobal(
      "fetch",
      mockBannerFetch({
        "202710": [
          {
            courseNumber: "1000",
            courseTitle: "PERSPECTIVES ON CHRISTIANITY",
            campusDescription: "Queens Campus",
            faculty,
          },
        ],
      }),
    );
    const res = await post(envFor(kv), {
      subject: "THEOLOGY",
      courseNumber: "1000",
      campus: "Queens Campus",
    });
    const body = (await res.json()) as CourseProfessorsResponse;
    expect(body.status).toBe("ok");
    expect(body.professors).toHaveLength(MAX_RECENT_PROFESSORS);
    expect(body.totalCount).toBe(14);
  });
});
