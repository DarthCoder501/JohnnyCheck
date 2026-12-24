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

/**
 * Read local hits and misses, then paint once.
 * shortcut: a chip already on screen stays until Banner replaces the cell, including after its entry expires
 */
export async function paintSlots(
  slots: readonly Paintable[],
  local: LocalRatings | undefined,
  deliver: ((message: { items: RatingRequestItem[] }) => void) | undefined,
  stale: () => boolean,
  wake?: () => void,
): Promise<Map<string, Paintable[]>> {
  if (stale()) return new Map();
  const keys = [...new Set(slots.map((slot) => slot.key))];
  let stored: { [key: string]: unknown } = {};
  if (local !== undefined && keys.length > 0) {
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
  for (const slot of slots) {
    if (!slot.cell.isConnected) continue;
    const hit = storedResult(stored[slot.key], now);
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
    if (stored !== null) items[key] = stored;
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
  return () => {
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
        .then(reply => {
          if (reply !== null) onReply(reply);
        })
        .finally(() => {
          active--;
          pump();
        });
    }
  };
  return ({ items }) => {
    queue.push(...chunkRequestItems(items));
    pump();
  };
}

/** Promise-returning ratings lookup for on-demand dropdowns. */
export function pageDeliverRatings():
  | ((message: { items: RatingRequestItem[] }) => Promise<RatingsResponse | null>)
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
      return parseCourseProfessorsResponse(value) ?? unavailableCourseProfessors();
    } catch {
      return unavailableCourseProfessors();
    }
  };
}
