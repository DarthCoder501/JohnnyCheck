import { parseRatingsRequest } from "../../shared/src/batch";
import { resolveCampus } from "../../shared/src/campus";
import {
  MAX_UPSTREAM_FETCHES,
  isFreshStoredRating,
  notListedResult,
  toStoredRating,
  unavailableResult,
  type MatchReason,
  type RatingRequestItem,
  type RatingResult,
  type RatingsResponse,
} from "../../shared/src/contract";
import { localCacheKey } from "../../shared/src/keys";
import { parseInstructor, type ParsedName } from "../../shared/src/names";
import { rankMatch, type Teacher } from "../../shared/src/rank";
import { loadSchoolTeachers, type FetchBudget } from "./rmp";

export interface RatingsKv {
  get(key: string): Promise<string | null>;
  getWithMetadata?(
    keys: string[],
    type: "text",
  ): Promise<Map<string, { value: string | null }>>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
}

export interface Env {
  cacheVersion: number;
  rmpToken: string;
  RATINGS: RatingsKv;
}

function isHit(
  result: RatingResult,
): result is Extract<RatingResult, { status: "rated" | "unrated" }> {
  return result.status === "rated" || result.status === "unrated";
}

function deduped(teachers: readonly Teacher[]): Teacher[] {
  const seen = new Set<number>();
  const unique: Teacher[] = [];
  for (const teacher of teachers) {
    if (seen.has(teacher.legacyId)) {
      continue;
    }
    seen.add(teacher.legacyId);
    unique.push(teacher);
  }
  return unique;
}

/** One person on an unfinished broad search is not unique across the four listings. */
function asPossible(
  result: Extract<RatingResult, { status: "rated" | "unrated" }>,
): RatingResult {
  if (result.match === "possible") {
    return result;
  }
  const reasons: MatchReason[] = result.reasons.includes("unknown_campus")
    ? result.reasons
    : [...result.reasons, "unknown_campus"];
  return { ...result, match: "possible", reasons };
}

async function readFresh(
  kv: RatingsKv,
  key: string,
  nowMs: number,
): Promise<RatingResult | null> {
  let raw: string | null;
  try {
    raw = await kv.get(key);
  } catch {
    console.warn(JSON.stringify({ event: "kv_read_failed" }));
    return null;
  }
  return freshRating(raw, nowMs);
}

function freshRating(raw: string | null, nowMs: number): RatingResult | null {
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isFreshStoredRating(parsed, nowMs) || !isHit(parsed.result)) {
      return null;
    }
    return parsed.result;
  } catch {
    console.warn(JSON.stringify({ event: "kv_bad_value" }));
    return null;
  }
}

async function storeHit(
  kv: RatingsKv,
  key: string,
  result: RatingResult,
  nowMs: number,
  written: Set<string>,
): Promise<void> {
  if (!isHit(result) || written.has(key)) {
    return;
  }
  const stored = toStoredRating(result, nowMs);
  if (stored === null) {
    return;
  }
  try {
    await kv.put(key, JSON.stringify(stored), {
      expirationTtl: result.ttlSeconds,
    });
    written.add(key);
  } catch {
    console.warn(JSON.stringify({ event: "kv_write_failed" }));
  }
}

async function searchSchools(
  item: RatingRequestItem,
  name: ParsedName,
  env: Env,
  budget: FetchBudget,
  nowMs: number,
): Promise<RatingResult> {
  const campus = resolveCampus(item.campus);
  const gathered: Teacher[] = [];
  let sawTruncation = false;
  let ranked: RatingResult = notListedResult();
  const load = (schoolId: number) =>
    loadSchoolTeachers({
      name,
      campus,
      subject: item.subject,
      schoolId,
      token: env.rmpToken,
      fetch,
      nowMs,
      budget,
    });
  // A broad lookup always needs all four listings. Known campuses retain
  // their exact-match early exit. Consume results in school order either way.
  const broad = campus.known ? null : await Promise.all(campus.schools.map(load));
  // Complete broad searches need a single ranking pass. Partial searches
  // below retain the last usable match if a later listing was truncated.
  if (broad && broad.every(result => result && !result.truncated)) {
    for (const result of broad) {
      if (result) gathered.push(...result.teachers);
    }
    return rankMatch(name, campus, item.subject, deduped(gathered));
  }
  for (const [index, schoolId] of campus.schools.entries()) {
    const loaded = broad ? broad[index] : await load(schoolId);
    if (!loaded) {
      if (!isHit(ranked)) {
        return unavailableResult();
      }
      return campus.known ? ranked : asPossible(ranked);
    }
    if (!loaded.teachers.length) {
      sawTruncation ||= loaded.truncated;
      continue;
    }
    gathered.push(...loaded.teachers);
    const previous: RatingResult = ranked;
    ranked = rankMatch(name, campus, item.subject, deduped(gathered));
    if (loaded.truncated && isHit(previous) && !isHit(ranked)) {
      ranked = previous;
    }
    if (loaded.truncated) {
      sawTruncation = true;
    }
    if (campus.known && isHit(ranked) && ranked.match === "exact") {
      return ranked;
    }
  }
  if (!isHit(ranked) && sawTruncation) {
    return unavailableResult();
  }
  if (!campus.known && sawTruncation && isHit(ranked)) {
    return asPossible(ranked);
  }
  return ranked;
}

export async function handleRatings(
  raw: string,
  env: Env,
): Promise<Response | RatingsResponse> {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    console.warn(JSON.stringify({ event: "ratings_rejected", reason: "json" }));
    return Response.json({ error: "Body must be JSON." }, { status: 400 });
  }
  const parsed = parseRatingsRequest(body);
  if (!parsed.ok) {
    console.warn(
      JSON.stringify({ event: "ratings_rejected", reason: "batch" }),
    );
    return Response.json({ error: parsed.error }, { status: 400 });
  }

  const nowMs = Date.now();
  const budget: FetchBudget = { used: 0, max: MAX_UPSTREAM_FETCHES };
  const written = new Set<string>();
  let kvHits = 0;
  const results: Record<string, RatingResult> = {};
  const counts = {
    skipped: 0,
    rated: 0,
    unrated: 0,
    not_listed: 0,
    unavailable: 0,
  };

  // Validation caps the batch at six. Share the upstream budget and resolve
  // aliases once, then publish in request order even when reads finish out of order.
  const rows = parsed.request.items.map((item) => prepare(item, env.cacheVersion));
  const unique = new Map<string, Prepared>();
  for (const row of rows) {
    if (row && !unique.has(row.key)) unique.set(row.key, row);
  }
  const kv = env.RATINGS;
  // A bulk read still costs one KV read per key, but only one binding call.
  let values: Map<string, { value: string | null }> | undefined;
  if (unique.size > 1 && kv.getWithMetadata) {
    try {
      values = await kv.getWithMetadata([...unique.keys()], "text");
    } catch {
      console.warn(JSON.stringify({ event: "kv_read_failed" }));
      values = new Map();
    }
  }
  const answers = new Map<string, SavedRating>();
  await Promise.all(
    [...unique.values()].map(async (row) => {
      const cached = values
        ? freshRating(values.get(row.key)?.value ?? null, nowMs)
        : await readFresh(kv, row.key, nowMs);
      const answer = await resolveRating(row, cached, env, budget, nowMs, written);
      answers.set(row.key, answer);
    }),
  );
  for (const [index, item] of parsed.request.items.entries()) {
    const row = rows[index];
    const saved = row && answers.get(row.key);
    if (!saved) {
      counts.skipped += 1;
      continue;
    }
    if (saved.cached) kvHits += 1;
    results[item.key] = saved.result;
    counts[saved.result.status] += 1;
  }

  console.log(
    JSON.stringify({
      event: "ratings",
      items: parsed.request.items.length,
      upstream: budget.used,
      kv: kvHits,
      ...counts,
    }),
  );

  return { cacheVersion: env.cacheVersion, results };
}

interface SavedRating {
  key: string;
  result: RatingResult;
  cached: boolean;
}

interface Prepared {
  item: RatingRequestItem;
  name: ParsedName;
  key: string;
}

function prepare(item: RatingRequestItem, version: number): Prepared | null {
  const name = parseInstructor(item.name);
  if (!name) return null;
  const key = localCacheKey(version, item.campus, item.subject, name);
  return { item, name, key };
}

async function resolveRating(
  { item, name, key }: Prepared,
  cached: RatingResult | null,
  env: Env,
  budget: FetchBudget,
  nowMs: number,
  written: Set<string>,
): Promise<SavedRating> {
  if (cached) return { key, result: cached, cached: true };
  const result = await searchSchools(item, name, env, budget, nowMs);
  await storeHit(env.RATINGS, key, result, nowMs, written);
  return { key, result, cached: false };
}

/** The scheduled warmer processes one instructor at a time. */
export async function rememberRating(
  item: RatingRequestItem,
  env: Env,
  budget: FetchBudget,
  nowMs: number,
  written: Set<string>,
): Promise<SavedRating | null> {
  const row = prepare(item, env.cacheVersion);
  if (!row) return null;
  const cached = await readFresh(env.RATINGS, row.key, nowMs);
  return resolveRating(row, cached, env, budget, nowMs, written);
}
