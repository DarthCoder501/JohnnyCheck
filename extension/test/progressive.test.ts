import { afterEach, expect, it, vi } from "vitest";
import {
  CLIENT_ID_HEADER,
  notListedResult,
  type RatingsResponse,
} from "../../shared/src/contract";
import { pageDeliver } from "../src/paint";
import { fetchRatings } from "../src/service-worker";

afterEach(() => vi.unstubAllGlobals());

function rows(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    key: String(index), name: "Ann Smith", campus: "Queens", subject: null,
  }));
}

it("shares four slots across scans and paints faster batches first", async () => {
  const requests: Array<{ keys: string[]; finish(): void }> = [];
  vi.stubGlobal("browser", { runtime: {
    sendMessage: ({ items }: { items: ReturnType<typeof rows> }) =>
      new Promise<RatingsResponse>((resolve) => {
        const keys = items.map(item => item.key);
        requests.push({
          keys,
          finish: () => resolve({
            cacheVersion: 1,
            results: Object.fromEntries(keys.map(key => [key, notListedResult()])),
          }),
        });
      }),
  } });
  const painted: string[][] = [];
  const deliver = pageDeliver(reply => painted.push(Object.keys(reply.results)));
  const items = rows(25);
  deliver({ items: items.slice(0, 24) });
  deliver({ items: items.slice(24) });
  expect(requests.map(r => r.keys.length)).toEqual([6, 6, 6, 6]);
  requests[1]?.finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(painted).toEqual([["6", "7", "8", "9", "10", "11"]]);
  expect(requests[4]?.keys).toEqual(["24"]);
  for (const request of requests) request.finish();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(new Set(painted.flat()).size).toBe(25);
});

it("shares the initial client ID and stops queued network posts after a 429", async () => {
  const values: Record<string, unknown> = {};
  const storage = {
    get: async () => ({ ...values }),
    set: async (items: Record<string, unknown>) => { Object.assign(values, items); },
  };
  const ids: Array<string | null> = [];
  const post: typeof fetch = async (_, init) => {
    ids.push(new Headers(init?.headers).get(CLIENT_ID_HEADER));
    return new Response(null, { status: 429 });
  };
  const lookup = (items: ReturnType<typeof rows>) => fetchRatings(items, storage, storage, post);
  await Promise.all(rows(4).map(item => lookup([item])));
  const reply = await lookup(rows(5));
  expect(ids).toHaveLength(4);
  expect(new Set(ids).size).toBe(1);
  expect(ids[0]).toBeTruthy();
  expect(Object.values(reply.results).every(r => r.status === "unavailable")).toBe(true);
});
