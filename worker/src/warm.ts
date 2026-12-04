import { MAX_UPSTREAM_FETCHES, type RatingRequestItem } from "../../shared/src/contract";
import type { FetchBudget } from "./rmp";
import {
  isWarmWindow,
  loadState,
  nyDate,
  saveState,
  CALENDAR_ROSTER,
  type CalendarState,
} from "./registration";
import { rememberRating, type Env, type RatingsKv } from "./ratings";

/** Free KV plan: 1,000 writes to different keys per day. */
export const DAILY_WRITE_CAP = 1000;

interface RosterRow {
  name: string;
  campus: string | null;
  subject: string | null;
}

async function readRoster(kv: RatingsKv): Promise<RosterRow[] | null> {
  const raw = await kv.get(CALENDAR_ROSTER);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const rows: RosterRow[] = [];
    for (const value of parsed) {
      if (typeof value !== "object" || value === null) continue;
      const row = value as { name?: unknown; campus?: unknown; subject?: unknown };
      if (typeof row.name !== "string") continue;
      rows.push({
        name: row.name,
        campus: typeof row.campus === "string" ? row.campus : null,
        subject: typeof row.subject === "string" ? row.subject : null,
      });
    }
    return rows;
  } catch {
    return null;
  }
}

/**
 * Walk the class-search roster already in KV. One weekly cron is the only trigger,
 * so this invocation continues until the daily write cap.
 * shortcut: free-plan CPU is 10 ms, so a long roster can be killed mid-walk; the cursor is saved after each row.
 */
export async function runWarm(
  env: Env,
  nowMs: number,
  cap = DAILY_WRITE_CAP,
): Promise<void> {
  const state = await loadState(env.RATINGS);
  if (state === null || !state.due) return;
  const today = nyDate(nowMs);
  if (state.writesDay !== today) {
    state.writesDay = today;
    state.writes = 0;
  }
  const roster = await readRoster(env.RATINGS);
  if (roster === null || roster.length === 0) {
    console.log(JSON.stringify({ event: "registration_warm", roster: 0, due: true }));
    await saveState(env.RATINGS, state);
    return;
  }
  if (state.cursor >= roster.length) state.cursor = 0;
  const budget: FetchBudget = { used: 0, max: MAX_UPSTREAM_FETCHES };
  const written = new Set<string>();
  let wrote = 0;
  while (state.cursor < roster.length && state.writes < cap) {
    const row = roster[state.cursor];
    if (!row) break;
    const item: RatingRequestItem = {
      key: String(state.cursor),
      name: row.name,
      campus: row.campus,
      subject: row.subject,
    };
    const saved = await rememberRating(item, env, budget, nowMs, written);
    if (saved === null) {
      state.cursor += 1;
      continue;
    }
    if (saved.result.status === "unavailable") break;
    if (!saved.cached && (saved.result.status === "rated" || saved.result.status === "unrated")) {
      state.writes += 1;
      wrote += 1;
    }
    state.cursor += 1;
    await saveState(env.RATINGS, state);
    if (budget.used >= budget.max) break;
  }
  if (state.cursor >= roster.length) state.cursor = 0;
  await saveState(env.RATINGS, state);
  console.log(
    JSON.stringify({
      event: "registration_warm",
      wrote,
      writes: state.writes,
      cursor: state.cursor,
    }),
  );
}

export async function armWarm(kv: RatingsKv, nowMs: number): Promise<CalendarState | null> {
  const state = await loadState(kv);
  if (state === null || state.due) return state;
  if (!isWarmWindow(state.dates, nyDate(nowMs))) return state;
  state.due = true;
  await saveState(kv, state);
  return state;
}
