import {
  MAX_RECENT_PROFESSORS,
  TTL_RATED_SECONDS,
  TTL_SHORT_SECONDS,
  isFreshStoredRating,
  parseCourseProfessorsRequest,
  unavailableCourseProfessors,
  type CourseProfessorsResponse,
  type RatingResult,
  type RecentProfessor,
} from "../../shared/src/contract";
import { isFiniteNumber, isRecord } from "../../shared/src/guards";
import { courseCacheKey, localCacheKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import {
  fetchCourseHistory,
  type BannerCourseHistory,
  type BannerProfessorRecord,
} from "./banner";
import type { Env, RatingsKv } from "./ratings";

interface StoredBannerHistory {
  history: BannerCourseHistory;
  expiresAt: number;
}

function isBannerProfessorRecord(
  value: unknown,
): value is BannerProfessorRecord {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    Array.isArray(value.terms) &&
    value.terms.every((t) => typeof t === "string") &&
    (value.campus === null || typeof value.campus === "string")
  );
}

function isFreshStoredHistory(
  value: unknown,
  nowMs: number,
): value is StoredBannerHistory {
  if (!isRecord(value) || !isFiniteNumber(value.expiresAt)) return false;
  if (value.expiresAt <= nowMs) return false;
  const h = value.history;
  if (!isRecord(h)) return false;
  return (
    (h.subjectCode === null || typeof h.subjectCode === "string") &&
    (h.courseTitle === null || typeof h.courseTitle === "string") &&
    Array.isArray(h.termsSearched) &&
    h.termsSearched.every((t) => typeof t === "string") &&
    Array.isArray(h.professors) &&
    h.professors.every(isBannerProfessorRecord) &&
    typeof h.totalCount === "number"
  );
}

async function readCachedHistory(
  kv: RatingsKv,
  key: string,
  nowMs: number,
): Promise<BannerCourseHistory | null> {
  let raw: string | null;
  try {
    raw = await kv.get(key);
  } catch {
    console.warn(JSON.stringify({ event: "course_kv_read_failed" }));
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isFreshStoredHistory(parsed, nowMs) ? parsed.history : null;
  } catch {
    return null;
  }
}

async function storeHistory(
  kv: RatingsKv,
  key: string,
  history: BannerCourseHistory,
  ttlSeconds: number,
  nowMs: number,
): Promise<void> {
  const payload: StoredBannerHistory = {
    history,
    expiresAt: nowMs + ttlSeconds * 1000,
  };
  try {
    await kv.put(key, JSON.stringify(payload), { expirationTtl: ttlSeconds });
  } catch {
    console.warn(JSON.stringify({ event: "course_kv_write_failed" }));
  }
}

async function readCachedRating(
  kv: RatingsKv,
  key: string,
  nowMs: number,
): Promise<RatingResult | null> {
  try {
    const raw = await kv.get(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isFreshStoredRating(parsed, nowMs)) return null;
    if (
      parsed.result.status !== "rated" &&
      parsed.result.status !== "unrated"
    ) {
      return null;
    }
    return parsed.result;
  } catch {
    return null;
  }
}

export async function handleCourseProfessors(
  request: Request,
  env: Env,
): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    console.warn(
      JSON.stringify({ event: "course_professors_rejected", reason: "json" }),
    );
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const parsed = parseCourseProfessorsRequest(body);
  if (!parsed.ok) {
    console.warn(
      JSON.stringify({
        event: "course_professors_rejected",
        reason: "request",
      }),
    );
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const { subject, courseNumber, campus } = parsed.request;
  const nowMs = Date.now();
  const key = courseCacheKey(env.cacheVersion, subject, courseNumber);

  let history = await readCachedHistory(env.RATINGS, key, nowMs);
  const kvHit = history !== null;

  if (history === null) {
    history = await fetchCourseHistory(subject, courseNumber, env.RATINGS);
    if (history === null) {
      console.warn(
        JSON.stringify({ event: "course_professors_unavailable", key }),
      );
      return Response.json(unavailableCourseProfessors(env.cacheVersion));
    }
    const ttlSeconds =
      history.professors.length > 0 ? TTL_RATED_SECONDS : TTL_SHORT_SECONDS;
    await storeHistory(env.RATINGS, key, history, ttlSeconds, nowMs);
  }

  const capped = history.professors.slice(0, MAX_RECENT_PROFESSORS);
  const professors: RecentProfessor[] = await Promise.all(
    capped.map(async (prof) => {
      const effectiveCampus = prof.campus ?? campus;
      const parsedName = parseInstructor(prof.name);
      const ratingKey =
        parsedName !== null
          ? localCacheKey(
              env.cacheVersion,
              effectiveCampus,
              subject,
              parsedName,
            )
          : "";
      const rating =
        ratingKey !== ""
          ? await readCachedRating(env.RATINGS, ratingKey, nowMs)
          : null;
      return {
        name: prof.name,
        terms: prof.terms,
        campus: effectiveCampus,
        ratingKey,
        rating,
      };
    }),
  );

  const kvRatings = professors.filter((p) => p.rating !== null).length;
  console.log(
    JSON.stringify({
      event: "course_professors",
      kvHit,
      professors: professors.length,
      totalCount: history.totalCount,
      kvRatings,
    }),
  );

  const response: CourseProfessorsResponse = {
    cacheVersion: env.cacheVersion,
    status: "ok",
    subjectCode: history.subjectCode,
    courseTitle: history.courseTitle,
    termsSearched: history.termsSearched,
    professors,
    totalCount: history.totalCount,
    ttlSeconds:
      professors.length > 0 ? TTL_SHORT_SECONDS : Math.min(TTL_SHORT_SECONDS, 6 * 60 * 60),
  };
  return Response.json(response);
}
