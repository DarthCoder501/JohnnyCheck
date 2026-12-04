import type { RatingsKv } from "./ratings";

/** Monday 15:00 UTC in February, March, October, and November. One cron. */
export const PAGE_CRON = "0 15 * 2,3,10,11 MON";

export const REGISTRAR_URL =
  "https://www.stjohns.edu/academics/office-registrar/registration";

export const CALENDAR_STATE = "calendar:state";
export const CALENDAR_ROSTER = "calendar:roster";

const MONTHS: Readonly<Record<string, number>> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const MONTH_PATTERN = Object.keys(MONTHS).join("|");
const DATE_PATTERN = new RegExp(`\\b(${MONTH_PATTERN})\\s+(\\d{1,2})\\b`, "gi");

export interface RegistrationDate {
  label: string;
  /** `YYYY-MM-DD` in the calendar year the season rule assigns. */
  day: string;
}

export interface ParsedRegistration {
  rawTables: string;
  hash: string;
  dates: RegistrationDate[];
}

export interface CalendarState {
  hash: string;
  dates: RegistrationDate[];
  due: boolean;
  seenSpring?: number;
  seenFall?: number;
  cursor: number;
  writesDay: string;
  writes: number;
}

export interface WatchResult {
  fetched: boolean;
  /** True when this run stored the first hash. That run does not mark a warm due. */
  first: boolean;
}

export function nyDate(nowMs: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(nowMs));
}

export function hashText(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function headingBefore(
  html: string,
  index: number,
): { season: string; year: number } | null {
  const matches = [
    ...html.slice(0, index).matchAll(/\b(Spring|Summer|Fall)\s+(\d{4})\b/gi),
  ];
  const last = matches.at(-1);
  const season = last?.[1];
  const yearText = last?.[2];
  if (!season || !yearText) return null;
  return { season: season.toLowerCase(), year: Number(yearText) };
}

/** Spring dates in October or November belong to the previous calendar year. */
function yearFor(season: string, seasonYear: number, month: number): number | null {
  if (season === "spring" && (month === 10 || month === 11)) return seasonYear - 1;
  if ((season === "summer" || season === "fall") && (month === 3 || month === 4)) {
    return seasonYear;
  }
  return null;
}

function datesFromTable(
  table: string,
  heading: { season: string; year: number } | null,
): RegistrationDate[] | null {
  if (!heading) return null;
  const dates: RegistrationDate[] = [];
  const rows = table.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].flatMap(
      (match) => {
        const inner = match[1];
        return inner === undefined ? [] : [stripTags(inner)];
      },
    );
    if (cells.length < 2) continue;
    const label = cells[0];
    const when = cells[cells.length - 1];
    if (!label || !when) continue;
    for (const match of when.matchAll(DATE_PATTERN)) {
      const monthName = match[1];
      const dayText = match[2];
      if (!monthName || !dayText) continue;
      const month = MONTHS[monthName.toLowerCase()];
      const dayNumber = Number(dayText);
      if (month === undefined || dayNumber < 1 || dayNumber > 31) continue;
      const year = yearFor(heading.season, heading.year, month);
      if (year === null) return null;
      dates.push({
        label,
        day: `${year}-${String(month).padStart(2, "0")}-${String(dayNumber).padStart(2, "0")}`,
      });
    }
  }
  return dates;
}

/** Hash is the date tables only. A heading that fails the season rule keeps the table and drops its dates. */
export function parseRegistrationPage(html: string): ParsedRegistration {
  const tables: { html: string; index: number }[] = [];
  for (const match of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    if (!DATE_PATTERN.test(stripTags(match[0]))) continue;
    DATE_PATTERN.lastIndex = 0;
    tables.push({ html: match[0], index: match.index ?? 0 });
    if (tables.length === 2) break;
  }
  const rawTables = tables.map((table) => table.html).join("\n");
  const dates: RegistrationDate[] = [];
  for (const table of tables) {
    const parsed = datesFromTable(table.html, headingBefore(html, table.index));
    if (parsed) dates.push(...parsed);
  }
  return { rawTables, hash: hashText(rawTables), dates };
}

function monthOf(day: string): number {
  return Number(day.slice(5, 7));
}

function yearOf(day: string): number {
  return Number(day.slice(0, 4));
}

export function daysUntil(today: string, day: string): number {
  const start = Date.parse(`${today}T00:00:00Z`);
  const end = Date.parse(`${day}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000);
}

function latestIn(
  dates: readonly RegistrationDate[],
  year: number,
  months: readonly number[],
): string | null {
  let latest: string | null = null;
  for (const date of dates) {
    if (yearOf(date.day) !== year || !months.includes(monthOf(date.day))) continue;
    if (latest === null || date.day > latest) latest = date.day;
  }
  return latest;
}

export function shouldFetchRegistration(
  nowMs: number,
  state: CalendarState | null,
): boolean {
  const today = nyDate(nowMs);
  const month = monthOf(today);
  const year = yearOf(today);
  if (month === 10 || month === 11) {
    if (state?.seenSpring === year) return false;
    const latest = latestIn(state?.dates ?? [], year, [10, 11]);
    if (latest !== null && latest < today) return false;
    return true;
  }
  if (month === 2 || month === 3) {
    if (state?.seenFall === year) return false;
    const latest = latestIn(state?.dates ?? [], year, [3, 4]);
    if (latest !== null && latest < today) return false;
    return true;
  }
  return false;
}

export function isWarmWindow(dates: readonly RegistrationDate[], today: string): boolean {
  return dates.some((date) => {
    const ahead = daysUntil(today, date.day);
    return ahead >= 0 && ahead <= 6;
  });
}

function seenFrom(dates: readonly RegistrationDate[]): Pick<
  CalendarState,
  "seenSpring" | "seenFall"
> {
  const seen: Pick<CalendarState, "seenSpring" | "seenFall"> = {};
  for (const date of dates) {
    const month = monthOf(date.day);
    const year = yearOf(date.day);
    if (month === 10 || month === 11) seen.seenSpring = year;
    if (month === 3 || month === 4) seen.seenFall = year;
  }
  return seen;
}

export async function loadState(kv: RatingsKv): Promise<CalendarState | null> {
  const raw = await kv.get(CALENDAR_STATE);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as CalendarState;
    if (typeof parsed.hash !== "string" || !Array.isArray(parsed.dates)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function saveState(kv: RatingsKv, state: CalendarState): Promise<void> {
  await kv.put(CALENDAR_STATE, JSON.stringify(state));
}

function emptyState(hash: string, dates: RegistrationDate[], today: string): CalendarState {
  return {
    hash,
    dates,
    due: false,
    ...seenFrom(dates),
    cursor: 0,
    writesDay: today,
    writes: 0,
  };
}

export async function watchRegistration(
  kv: RatingsKv,
  nowMs: number,
  fetchImpl: typeof fetch,
): Promise<WatchResult> {
  const previous = await loadState(kv);
  if (!shouldFetchRegistration(nowMs, previous)) {
    return { fetched: false, first: false };
  }
  let response: Response;
  try {
    response = await fetchImpl(REGISTRAR_URL);
  } catch {
    console.warn(JSON.stringify({ event: "registration_watch", fetched: false }));
    return { fetched: false, first: false };
  }
  if (!response.ok) {
    console.warn(
      JSON.stringify({ event: "registration_watch", fetched: false, status: response.status }),
    );
    return { fetched: false, first: false };
  }
  const parsed = parseRegistrationPage(await response.text());
  const today = nyDate(nowMs);
  const first = previous === null;
  let due = previous?.due ?? false;
  if (!first && parsed.hash !== previous.hash) {
    const future = parsed.dates
      .map((date) => date.day)
      .filter((day) => day > today)
      .sort();
    const earliest = future[0];
    const ahead = earliest === undefined ? null : daysUntil(today, earliest);
    due = ahead !== null && ahead <= 6;
  }
  if (first) due = false;
  const next = emptyState(parsed.hash, parsed.dates, today);
  next.due = due;
  next.cursor = previous?.cursor ?? 0;
  next.writesDay = previous?.writesDay ?? today;
  next.writes = previous?.writesDay === today ? (previous?.writes ?? 0) : 0;
  if (previous?.seenSpring !== undefined && next.seenSpring === undefined) {
    next.seenSpring = previous.seenSpring;
  }
  if (previous?.seenFall !== undefined && next.seenFall === undefined) {
    next.seenFall = previous.seenFall;
  }
  await saveState(kv, next);
  console.log(
    JSON.stringify({
      event: "registration_watch",
      fetched: true,
      first,
      due,
      dates: next.dates.length,
    }),
  );
  return { fetched: true, first };
}
