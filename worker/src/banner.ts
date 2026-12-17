import {
  TTL_RATED_SECONDS,
  TTL_SHORT_SECONDS,
} from "../../shared/src/contract";
import { isRecord } from "../../shared/src/guards";
import { courseNumberKey, courseSubjectKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import { cleanText } from "../../shared/src/normalize";
import { isPlaceholder } from "../../shared/src/placeholders";
import type { RatingsKv } from "./ratings";

export const BANNER_ORIGIN = "https://reg-prod.stjohns.elluciancloud.com:8103";
const BANNER_SSB = `${BANNER_ORIGIN}/StudentRegistrationSsb/ssb`;

const TERMS_KV_KEY = "banner:terms:v1";
const SUBJECTS_KV_PREFIX = "banner:subjects:v1:";
const MAIN_TERM_COUNT = 4;
const FALLBACK_TERM_COUNT = 2;
const SECTION_PAGE_SIZE = 50;

export interface BannerTerm {
  code: string;
  description: string;
}

export interface BannerSubject {
  code: string;
  description: string;
}

export interface BannerProfessorRecord {
  name: string;
  terms: string[];
  campus: string | null;
}

export interface BannerCourseHistory {
  subjectCode: string | null;
  courseTitle: string | null;
  termsSearched: string[];
  professors: BannerProfessorRecord[];
  totalCount: number;
}

interface BannerSection {
  courseNumber: string;
  courseTitle: string | null;
  campusDescription: string | null;
  faculty: string[];
}

export function cleanTermDescription(description: string): string {
  return cleanText(description)
    .replace(/\s*\(view only\)\s*$/i, "")
    .trim();
}

function isMainTermCode(code: string): boolean {
  return code.endsWith("70") || code.endsWith("10");
}

function parseTerms(value: unknown): BannerTerm[] | null {
  if (!Array.isArray(value)) return null;
  const terms: BannerTerm[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.code !== "string" ||
      typeof entry.description !== "string"
    ) {
      continue;
    }
    const code = entry.code.trim();
    const description = cleanTermDescription(entry.description);
    if (code === "" || description === "") continue;
    terms.push({ code, description });
  }
  return terms.length > 0 ? terms : null;
}

function parseSubjects(value: unknown): BannerSubject[] | null {
  if (!Array.isArray(value)) return null;
  const subjects: BannerSubject[] = [];
  for (const entry of value) {
    if (
      !isRecord(entry) ||
      typeof entry.code !== "string" ||
      typeof entry.description !== "string"
    ) {
      continue;
    }
    const code = entry.code.trim().toUpperCase();
    const description = cleanText(entry.description);
    if (code === "" || description === "") continue;
    subjects.push({ code, description });
  }
  return subjects.length > 0 ? subjects : null;
}

export function resolveSubjectCode(
  input: string,
  subjects: readonly BannerSubject[],
): string | null {
  const cleaned = cleanText(input);
  if (cleaned === "") return null;
  const upper = cleaned.toUpperCase();
  const byCode = subjects.find((s) => s.code.toUpperCase() === upper);
  if (byCode) return byCode.code;

  const byExactDesc = subjects.find(
    (s) => cleanText(s.description).toUpperCase() === upper,
  );
  if (byExactDesc) return byExactDesc.code;

  const inputKey = courseSubjectKey(cleaned);
  if (inputKey === "_") return null;

  const byKey = subjects.find(
    (s) => courseSubjectKey(s.description) === inputKey,
  );
  if (byKey) return byKey.code;

  const prefixMatches = subjects.filter((s) =>
    courseSubjectKey(s.description).startsWith(inputKey),
  );
  if (prefixMatches.length === 1 && prefixMatches[0]) {
    return prefixMatches[0].code;
  }

  return null;
}

function mergeCookies(jar: Map<string, string>, headers: Headers): void {
  const rawList: string[] =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : (() => {
          const single = headers.get("set-cookie");
          return single ? single.split(/,(?=\s*[A-Za-z0-9_-]+=)/) : [];
        })();
  for (const cookie of rawList) {
    const pair = cookie.split(";")[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}

function cookieHeader(jar: ReadonlyMap<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function workerFetch(
  fetchImpl: typeof fetch,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  return Reflect.apply(fetchImpl, globalThis, init ? [url, init] : [url]);
}

async function loadTerms(
  kv: RatingsKv,
  fetchImpl: typeof fetch,
): Promise<BannerTerm[] | null> {
  try {
    const cached = await kv.get(TERMS_KV_KEY);
    if (cached !== null) {
      const parsed = parseTerms(JSON.parse(cached));
      if (parsed !== null) return parsed;
    }
  } catch {
    // fall through to upstream fetch
  }
  try {
    const response = await workerFetch(
      fetchImpl,
      `${BANNER_SSB}/classSearch/getTerms?searchTerm=&offset=1&max=20`,
    );
    if (!response.ok) return null;
    const terms = parseTerms(await response.json());
    if (terms === null) return null;
    try {
      await kv.put(TERMS_KV_KEY, JSON.stringify(terms), {
        expirationTtl: TTL_SHORT_SECONDS,
      });
    } catch {
      console.warn(JSON.stringify({ event: "banner_terms_kv_write_failed" }));
    }
    return terms;
  } catch {
    console.warn(JSON.stringify({ event: "banner_terms_fetch_failed" }));
    return null;
  }
}

async function loadSubjects(
  termCode: string,
  kv: RatingsKv,
  fetchImpl: typeof fetch,
): Promise<BannerSubject[] | null> {
  const kvKey = `${SUBJECTS_KV_PREFIX}${termCode}`;
  try {
    const cached = await kv.get(kvKey);
    if (cached !== null) {
      const parsed = parseSubjects(JSON.parse(cached));
      if (parsed !== null) return parsed;
    }
  } catch {
    // fall through to upstream fetch
  }
  try {
    const response = await workerFetch(
      fetchImpl,
      `${BANNER_SSB}/classSearch/get_subject?searchTerm=&term=${encodeURIComponent(termCode)}&offset=1&max=500`,
    );
    if (!response.ok) return null;
    const subjects = parseSubjects(await response.json());
    if (subjects === null) return null;
    try {
      await kv.put(kvKey, JSON.stringify(subjects), {
        expirationTtl: TTL_RATED_SECONDS,
      });
    } catch {
      console.warn(
        JSON.stringify({ event: "banner_subjects_kv_write_failed" }),
      );
    }
    return subjects;
  } catch {
    console.warn(JSON.stringify({ event: "banner_subjects_fetch_failed" }));
    return null;
  }
}

function parseSections(body: unknown): BannerSection[] | null {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  const sections: BannerSection[] = [];
  for (const entry of body.data) {
    if (!isRecord(entry) || typeof entry.courseNumber !== "string") continue;
    const faculty: string[] = [];
    if (Array.isArray(entry.faculty)) {
      for (const member of entry.faculty) {
        if (isRecord(member) && typeof member.displayName === "string") {
          const cleaned = cleanText(member.displayName);
          if (cleaned !== "") faculty.push(cleaned);
        }
      }
    }
    sections.push({
      courseNumber: cleanText(entry.courseNumber),
      courseTitle:
        typeof entry.courseTitle === "string" && entry.courseTitle.trim() !== ""
          ? cleanText(entry.courseTitle)
          : null,
      campusDescription:
        typeof entry.campusDescription === "string" &&
        entry.campusDescription.trim() !== ""
          ? cleanText(entry.campusDescription)
          : null,
      faculty,
    });
  }
  return sections;
}

async function fetchTermSections(
  termCode: string,
  subjectCode: string,
  courseNumber: string,
  jar: Map<string, string>,
  fetchImpl: typeof fetch,
): Promise<BannerSection[] | null> {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    };
    const existing = cookieHeader(jar);
    if (existing !== "") headers.cookie = existing;
    const termRes = await workerFetch(
      fetchImpl,
      `${BANNER_SSB}/term/search?mode=search`,
      {
        method: "POST",
        headers,
        body: `term=${encodeURIComponent(termCode)}&studyPath=&studyPathText=&startDatepicker=&endDatepicker=`,
      },
    );
    mergeCookies(jar, termRes.headers);
    if (!termRes.ok) {
      await termRes.body?.cancel();
      return null;
    }
    await termRes.body?.cancel();

    const searchHeaders: Record<string, string> = {};
    const cookie = cookieHeader(jar);
    if (cookie !== "") searchHeaders.cookie = cookie;
    const query = new URLSearchParams({
      txt_subject: subjectCode,
      txt_courseNumber: courseNumber,
      txt_term: termCode,
      pageOffset: "0",
      pageMaxSize: String(SECTION_PAGE_SIZE),
    });
    const searchRes = await workerFetch(
      fetchImpl,
      `${BANNER_SSB}/searchResults/searchResults?${query.toString()}`,
      { headers: searchHeaders },
    );
    mergeCookies(jar, searchRes.headers);
    if (!searchRes.ok) {
      await searchRes.body?.cancel();
      return null;
    }
    return parseSections(await searchRes.json());
  } catch {
    return null;
  }
}

interface AggregatedProfessor {
  name: string;
  terms: string[];
  campus: string | null;
  sectionCount: number;
  latestTermIndex: number;
}

export async function fetchCourseHistory(
  subject: string,
  courseNumber: string,
  kv: RatingsKv,
  fetchImpl: typeof fetch = fetch,
): Promise<BannerCourseHistory | null> {
  const terms = await loadTerms(kv, fetchImpl);
  if (terms === null || terms.length === 0) return null;

  const latestTerm = terms[0];
  if (!latestTerm) return null;

  const subjects = await loadSubjects(latestTerm.code, kv, fetchImpl);
  if (subjects === null) return null;

  const subjectCode = resolveSubjectCode(subject, subjects);
  if (subjectCode === null) {
    return {
      subjectCode: null,
      courseTitle: null,
      termsSearched: [],
      professors: [],
      totalCount: 0,
    };
  }

  const mainTerms = terms.filter((t) => isMainTermCode(t.code));
  const primaryTerms = (mainTerms.length > 0 ? mainTerms : terms).slice(
    0,
    MAIN_TERM_COUNT,
  );
  const primaryCodes = new Set(primaryTerms.map((t) => t.code));
  const fallbackTerms = terms
    .filter((t) => !primaryCodes.has(t.code))
    .slice(0, FALLBACK_TERM_COUNT);

  const targetNumber = courseNumberKey(courseNumber);
  const jar = new Map<string, string>();
  const aggregated = new Map<string, AggregatedProfessor>();
  const termsSearched: string[] = [];
  let courseTitle: string | null = null;
  let succeededTerms = 0;

  const searchBatch = async (
    batch: readonly BannerTerm[],
    indexOffset: number,
  ): Promise<void> => {
    for (let i = 0; i < batch.length; i += 1) {
      const term = batch[i];
      if (!term) continue;
      const sections = await fetchTermSections(
        term.code,
        subjectCode,
        courseNumber,
        jar,
        fetchImpl,
      );
      if (sections === null) continue;
      succeededTerms += 1;
      termsSearched.push(term.description);
      const termIndex = indexOffset + i;
      for (const section of sections) {
        if (courseNumberKey(section.courseNumber) !== targetNumber) continue;
        if (courseTitle === null && section.courseTitle !== null) {
          courseTitle = section.courseTitle;
        }
        for (const rawName of section.faculty) {
          if (isPlaceholder(rawName)) continue;
          const parsed = parseInstructor(rawName);
          if (parsed === null) continue;
          const personId = `${parsed.familyKey}:${parsed.givenKey}`;
          const existing = aggregated.get(personId);
          if (existing === undefined) {
            aggregated.set(personId, {
              name: rawName,
              terms: [term.description],
              campus: section.campusDescription,
              sectionCount: 1,
              latestTermIndex: termIndex,
            });
          } else {
            existing.sectionCount += 1;
            if (!existing.terms.includes(term.description)) {
              existing.terms.push(term.description);
            }
            if (existing.campus === null && section.campusDescription !== null) {
              existing.campus = section.campusDescription;
            }
          }
        }
      }
    }
  };

  await searchBatch(primaryTerms, 0);
  if (aggregated.size === 0 && fallbackTerms.length > 0 && succeededTerms > 0) {
    await searchBatch(fallbackTerms, primaryTerms.length);
  }

  if (succeededTerms === 0) return null;

  const sorted = [...aggregated.values()].sort((a, b) => {
    if (a.latestTermIndex !== b.latestTermIndex) {
      return a.latestTermIndex - b.latestTermIndex;
    }
    if (a.terms.length !== b.terms.length) {
      return b.terms.length - a.terms.length;
    }
    if (a.sectionCount !== b.sectionCount) {
      return b.sectionCount - a.sectionCount;
    }
    return a.name.localeCompare(b.name);
  });

  return {
    subjectCode,
    courseTitle,
    termsSearched,
    professors: sorted.map(({ name, terms: profTerms, campus }) => ({
      name,
      terms: profTerms,
      campus,
    })),
    totalCount: sorted.length,
  };
}
