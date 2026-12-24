import { chunkRequestItems } from "../../shared/src/batch";
import {
  isCacheable,
  isRatingResult,
  parseCourseProfessorsResponse,
  parseRatingsResponse,
  toStoredRating,
  unavailableCourseProfessors,
  type CourseProfessorsRequest,
  type CourseProfessorsResponse,
  type RatingRequestItem,
  type RatingResult,
  type RatingsResponse,
} from "../../shared/src/contract";
import { type ChipPaint } from "./chip";
import { extensionApi } from "./browser-api";

export interface LocalRatings {
  get(keys: readonly string[]): Promise<{ [key: string]: unknown }>;
  set(items: { [key: string]: unknown }): Promise<void>;
}

export interface Paintable {
  key: string;
  item: RatingRequestItem;
  cell: HTMLElement;
  hasChip(): boolean;
  show(paint: ChipPaint, refresh?: boolean): void;
}

/** A stored `not_listed`, `rated`, or `unrated` entry that has not expired. */
export function storedResult(
  value: unknown,
  nowMs: number,
): RatingResult | null {
  if (typeof value !== "object" || value === null) return null;
  if (!("expiresAt" in value) || !("result" in value)) return null;
  const { expiresAt, result } = value;
  if (typeof expiresAt !== "number" || expiresAt <= nowMs) return null;
  if (!isRatingResult(result) || !isCacheable(result)) return null;
  return result;
}

// One observer owns this cache. Toggle and version changes discard it.
// Keep the original expiry even when the same results are shown repeatedly.
function remember(
  memory: Map<string, unknown>,
  key: string,
  entry: unknown,
): void {
  if (memory.size >= 256 && !memory.has(key)) {
    const oldest = memory.keys().next();
    if (!oldest.done) memory.delete(oldest.value);
  }
  memory.set(key, entry);
}

/**
 * Paint memory hits immediately, then batch the remaining storage reads.
 * shortcut: a chip already on screen stays until Banner replaces the cell, including after its entry expires
 */
export async function paintSlots(
  slots: readonly Paintable[],
  local: LocalRatings | undefined,
  deliver: ((message: { items: RatingRequestItem[] }) => void) | undefined,
  stale: () => boolean,
  wake: (() => void) | undefined,
  memory: Map<string, unknown>,
): Promise<Map<string, Paintable[]>> {
  if (stale()) return new Map();
  const started = Date.now();
  const keys: string[] = [];
  const hits = new Map<string, RatingResult>();
  for (const key of new Set(slots.map((slot) => slot.key))) {
    const hit = storedResult(memory.get(key), started);
    if (hit) hits.set(key, hit);
    else keys.push(key);
  }
  for (const slot of slots) {
    const hit = hits.get(slot.key);
    if (hit && slot.cell.isConnected && !slot.hasChip()) slot.show(hit);
  }
  if (!keys.length) {
    wake?.();
    return new Map();
  }
  const missing = slots.filter((slot) => !hits.has(slot.key));
  let stored: { [key: string]: unknown } = {};
  if (local !== undefined) {
    try {
      stored = await local.get(keys);
    } catch {
      stored = {};
    }
    if (stale()) return new Map();
  }
  const pending = new Map<string, Paintable[]>();
  const misses: RatingRequestItem[] = [];
  const seen = new Set<string>();
  const now = Date.now();
  for (const key of keys) {
    const hit = storedResult(stored[key], now);
    if (!hit) continue;
    hits.set(key, hit);
    remember(memory, key, stored[key]);
  }
  for (const slot of missing) {
    if (!slot.cell.isConnected) continue;
    const hit = hits.get(slot.key) ?? null;
    const fresh = !slot.hasChip();
    if (fresh) slot.show(hit ?? "loading");
    if (hit !== null) continue;
    const waiting = pending.get(slot.key) ?? [];
    waiting.push(slot);
    pending.set(slot.key, waiting);
    if (!fresh || seen.has(slot.key)) continue;
    seen.add(slot.key);
    misses.push(slot.item);
  }
  if (misses.length > 0 && deliver !== undefined) deliver({ items: misses });
  if (!stale()) wake?.();
  return pending;
}

export function paintReply(
  reply: RatingsResponse,
  cacheVersion: number,
  pending: ReadonlyMap<string, readonly Paintable[]>,
  local: LocalRatings | undefined,
  nowMs: number,
  memory: Map<string, unknown>,
): void {
  if (reply.cacheVersion !== cacheVersion) return;
  const items: { [key: string]: unknown } = {};
  for (const [key, result] of Object.entries(reply.results)) {
    if (!isRatingResult(result)) continue;
    for (const slot of pending.get(key) ?? []) {
      if (!slot.cell.isConnected) continue;
      slot.show(result, true);
    }
    const stored = toStoredRating(result, nowMs);
    if (stored !== null) {
      remember(memory, key, stored);
      items[key] = stored;
    }
  }
  if (local === undefined || Object.keys(items).length === 0) return;
  void local.set(items).catch(() => undefined);
}

export function pageLocal(): LocalRatings | undefined {
  const area = extensionApi()?.storage?.local;
  if (area === undefined) return undefined;
  return {
    get: (keys) => area.get([...keys]),
    set: (items) => area.set(items),
  };
}

/** Asks the background script to check `/v1/version` without waiting on the paint. */
export function pageWake(): (() => void) | undefined {
  const runtime = extensionApi()?.runtime;
  if (runtime?.sendMessage === undefined) return undefined;
  let lastWake = -Infinity;
  return () => {
    // Coalesce bursts of scans without changing the background version interval.
    const now = performance.now();
    if (now - lastWake < 1000) return;
    lastWake = now;
    // A reload leaves this page's content script alive; the promise rejects.
    void runtime.sendMessage({ checkVersion: true }).catch(() => undefined);
  };
}

/** Content script to background script. The listener's return value is the ratings body. */
export function pageDeliver(
  onReply: (reply: RatingsResponse) => void,
): (message: { items: RatingRequestItem[] }) => void {
  // Share the queue across scans so incremental Banner updates cannot
  // multiply the number of simultaneous background requests.
  const queue: RatingRequestItem[][] = [];
  const outstanding = new Set<string>();
  const maxActive = 4;
  let active = 0;
  const pump = () => {
    const send = pageDeliverRatings();
    if (!send) return;
    while (active < maxActive) {
      const items = queue.shift();
      if (!items) return;
      active++;
      void send({ items })
        .then((reply) => {
          if (reply !== null) onReply(reply);
        })
        .finally(() => {
          for (const item of items) outstanding.delete(item.key);
          active--;
          pump();
        });
    }
  };
  return ({ items }) => {
    // Banner can replace a cell before its queued or active lookup returns.
    // The reply is routed by key to all current cells, including replacements.
    const fresh = items.filter(({ key }) => {
      if (outstanding.has(key)) return false;
      outstanding.add(key);
      return true;
    });
    queue.push(...chunkRequestItems(fresh));
    pump();
  };
}

/** Promise-returning ratings lookup for on-demand dropdowns. */
export function pageDeliverRatings():
  | ((message: {
      items: RatingRequestItem[];
    }) => Promise<RatingsResponse | null>)
  | undefined {
  const runtime = extensionApi()?.runtime;
  if (runtime?.sendMessage === undefined) return undefined;
  return async (message) => {
    try {
      const value: unknown = await runtime.sendMessage(message);
      return parseRatingsResponse(value);
    } catch {
      return null;
    }
  };
}

/** Content script to background script for recent professors of an unassigned course. */
export function pageDeliverCourse():
  | ((request: CourseProfessorsRequest) => Promise<CourseProfessorsResponse>)
  | undefined {
  const runtime = extensionApi()?.runtime;
  if (runtime?.sendMessage === undefined) return undefined;
  return async (request) => {
    try {
      const value: unknown = await runtime.sendMessage({
        courseProfessors: request,
      });
      return (
        parseCourseProfessorsResponse(value) ?? unavailableCourseProfessors()
      );
    } catch {
      return unavailableCourseProfessors();
    }
  };
}
