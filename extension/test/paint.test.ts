import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import {
  TTL_SHORT_SECONDS,
  notListedResult,
  unavailableResult,
  type RatedResult,
} from "../../shared/src/contract";
import { localCacheKey } from "../../shared/src/keys";
import { parseInstructor } from "../../shared/src/names";
import { runContentScript } from "../src/content-script";
import { type RatingsQueryMessage } from "../src/grid";
import { pageDeliver, pageWake, type LocalRatings } from "../src/paint";

function rated(): RatedResult {
  return {
    status: "rated",
    match: "exact",
    reasons: ["initial"],
    legacyId: 4242,
    rmpName: "John Smith",
    department: "History",
    schoolName: "Queens",
    numRatings: 28,
    quality: 4.5,
    difficulty: null,
    wouldTakeAgain: null,
    ttlSeconds: TTL_SHORT_SECONDS,
  };
}

function instructorHtml(name: string): string {
  return `<a class="email instructor-contact-link" href="mailto:secret@example.edu">${name}</a> (Primary)<br>`;
}

function grid(name: string, subject: string): string {
  return `<ssb-class-search-results><div class="class-search-results-grid"><table class="grid" role="grid"><thead><tr><th data-property="instructor">Instructor</th><th data-property="campus">Campus</th><th data-property="subjectDescription">Subject Description</th></tr></thead><tbody><tr role="row"><td data-property="instructor">${instructorHtml(name)}</td><td data-property="campus"> Queens Campus</td><td data-property="subjectDescription">${subject}</td></tr></tbody></table></div></ssb-class-search-results>`;
}

function mount(name: string, subject: string): Window {
  const window = new Window({
    url: "https://reg-prod.stjohns.elluciancloud.com:8103/StudentRegistrationSsb/ssb/classSearch/classSearch",
  });
  const style = window.document.createElement("style");
  style.textContent = readFileSync(
    new URL("../content.css", import.meta.url),
    "utf8",
  );
  window.document.head.append(style);
  window.document.body.innerHTML = `<div id="searchResultsParent">${grid(name, subject)}</div>`;
  return window;
}

function keyFor(name: string, subject: string): string {
  const parsed = parseInstructor(name);
  if (parsed === null) throw new Error("name did not parse");
  return localCacheKey(1, " Queens Campus", subject, parsed);
}

interface MemoryLocal extends LocalRatings {
  values: { [key: string]: unknown };
  sets: { [key: string]: unknown }[];
}

function memoryLocal(initial: { [key: string]: unknown } = {}): MemoryLocal {
  const values = { ...initial };
  const sets: { [key: string]: unknown }[] = [];
  return {
    values,
    sets,
    get: (keys) => {
      const stored: { [key: string]: unknown } = {};
      for (const key of keys) {
        if (key in values) stored[key] = values[key];
      }
      return Promise.resolve(stored);
    },
    set: (items) => {
      Object.assign(values, items);
      sets.push(items);
      return Promise.resolve();
    },
  };
}

function chip(window: Window) {
  const found = window.document.querySelector(".rspr-chip");
  if (found === null) throw new Error("chip missing");
  return found;
}

async function shown(
  window: Window,
  local: LocalRatings,
  deliver: (message: RatingsQueryMessage) => void,
) {
  const session = runContentScript(
    window.document,
    "8103",
    undefined,
    undefined,
    local,
    deliver,
  );
  if (session === null) throw new Error("content script did not start");
  await window.happyDOM.waitUntilComplete();
  return session;
}

describe("extension paint", () => {
  it("paints a local hit on one insert and does not message the service worker", async () => {
    const source = [
      readFileSync(new URL("../src/paint.ts", import.meta.url), "utf8"),
      readFileSync(
        new URL("../src/content-script.ts", import.meta.url),
        "utf8",
      ),
      readFileSync(new URL("../src/grid.ts", import.meta.url), "utf8"),
    ].join("\n");
    expect(source).not.toMatch(/fetch\(/);

    const key = keyFor("John Smith", "HISTORY");
    const local = memoryLocal({
      [key]: { result: rated(), expiresAt: Date.now() + 60_000 },
    });
    const messages: RatingsQueryMessage[] = [];
    const texts: string[] = [];
    const window = mount("John Smith", "HISTORY");
    const parent = window.document.getElementById("searchResultsParent");
    if (parent === null) throw new Error("parent missing");
    const observer = new window.MutationObserver(() => {
      const painted = parent.querySelector(".rspr-chip");
      if (painted !== null) texts.push(painted.textContent ?? "");
    });
    observer.observe(parent, { childList: true, subtree: true });
    await shown(window, local, (message) => messages.push(message));

    expect(messages).toEqual([]);
    expect(texts.some((text) => text.includes("4.5"))).toBe(true);
    expect(texts.some((text) => text === "")).toBe(false);
    const painted = chip(window);
    expect(painted.querySelector(".rspr-mark")).not.toBeNull();
    expect(painted.textContent).toContain("4.5");
    expect(painted.textContent).toContain("28");
  });

  it("paints the diamond first on a miss, then the text, without a second height change", async () => {
    const local = memoryLocal();
    const reads = vi.spyOn(local, "get");
    const messages: RatingsQueryMessage[] = [];
    const window = mount("John Smith", "HISTORY");
    const session = await shown(window, local, (message) =>
      messages.push(message),
    );

    const loading = chip(window);
    expect(loading.querySelector(".rspr-mark")).not.toBeNull();
    expect(loading.textContent).toBe("");
    const style = window.getComputedStyle(loading);
    expect(style.minHeight).toBe("24px");
    const before = style.height;
    expect(messages).toHaveLength(1);
    const key = messages[0]?.items[0]?.key;
    if (key === undefined) throw new Error("miss was not requested");

    session.applyReply({ cacheVersion: 1, results: { [key]: rated() } });

    await window.happyDOM.waitUntilComplete();
    // One version read and one ratings read. Neither insert triggers a rescan.
    expect(reads).toHaveBeenCalledTimes(2);
    const filled = chip(window);
    expect(window.document.querySelectorAll(".rspr-chip")).toHaveLength(1);
    expect(filled.querySelector(".rspr-mark")).not.toBeNull();
    expect(filled.textContent).toContain("4.5");
    expect(window.getComputedStyle(filled).height).toBe(before);
    expect(window.getComputedStyle(filled).minHeight).toBe("24px");
  });

  it("does not paint an Accounting entry on a History row, and ignores a detached cell", async () => {
    const name = "John Smith";
    const history = keyFor(name, "HISTORY");
    const accounting = keyFor(name, "ACCOUNTING");
    expect(history).not.toBe(accounting);
    const local = memoryLocal({
      [accounting]: { result: rated(), expiresAt: Date.now() + 60_000 },
    });
    const messages: RatingsQueryMessage[] = [];
    const window = mount(name, "HISTORY");
    const cell = window.document.querySelector(
      "td[data-property='instructor']",
    );
    if (cell === null) throw new Error("cell missing");
    const session = await shown(window, local, (message) =>
      messages.push(message),
    );

    expect(chip(window).textContent).toBe("");
    expect(
      messages.flatMap((message) => message.items.map((item) => item.key)),
    ).toEqual([history]);

    cell.remove();
    session.applyReply({ cacheVersion: 1, results: { [history]: rated() } });
    expect(cell.textContent).not.toContain("4.5");
    expect(window.document.body.textContent).not.toContain("4.5");
  });

  it("reads only changed rows and preserves outstanding replies for other rows", async () => {
    const window = mount("John Smith", "HISTORY");
    const body = window.document.querySelector("tbody")!;
    const second = body.querySelector("tr")!.cloneNode(true);
    second.querySelector("td")!.innerHTML = instructorHtml("Ann Jones");
    body.appendChild(second);
    const local = memoryLocal();
    const reads = vi.spyOn(local, "get");
    const messages: RatingsQueryMessage[] = [];
    const session = await shown(window, local, (message) =>
      messages.push(message),
    );
    const cells = body.querySelectorAll("td[data-property=instructor]");
    reads.mockClear();
    body.querySelector("tr")!.setAttribute("aria-selected", "true");
    await window.happyDOM.waitUntilComplete();
    expect(reads).not.toHaveBeenCalled();
    cells[1]!.innerHTML = instructorHtml("Ann Brown");
    await window.happyDOM.waitUntilComplete();
    expect(reads.mock.calls).toEqual([[[keyFor("Ann Brown", "HISTORY")]]]);
    expect(messages).toHaveLength(2);
    session.applyReply({
      cacheVersion: 1,
      results: {
        [keyFor("John Smith", "HISTORY")]: rated(),
        [keyFor("Ann Jones", "HISTORY")]: notListedResult(),
      },
    });
    expect(cells[0]!.textContent).toContain("4.5");
    expect(cells[1]!.textContent).not.toContain("Not Listed");
  });

  it("reuses a local hit across table replacements only until its original expiry", async () => {
    const key = keyFor("John Smith", "HISTORY");
    const expiresAt = Date.now() + 60_000;
    const local = memoryLocal({ [key]: { result: rated(), expiresAt } });
    const reads = vi.spyOn(local, "get");
    const window = mount("John Smith", "HISTORY");
    const deliver = vi.fn();
    await shown(window, local, deliver);
    const parent = window.document.getElementById("searchResultsParent")!;
    reads.mockClear();
    parent.innerHTML = grid("John Smith", "HISTORY");
    await window.happyDOM.waitUntilComplete();
    expect(chip(window).textContent).toContain("4.5");
    expect(reads).not.toHaveBeenCalled();
    const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt);
    try {
      parent.innerHTML = grid("John Smith", "HISTORY");
      await window.happyDOM.waitUntilComplete();
      expect(reads).toHaveBeenCalledWith([key]);
      expect(deliver).toHaveBeenCalledTimes(1);
      expect(chip(window).textContent).toBe("");
    } finally {
      clock.mockRestore();
    }
  });

  it("shares a queued lookup across rescans and releases it after completion", async () => {
    const sendMessage = vi.fn(async () => ({ cacheVersion: 1, results: {} }));
    vi.stubGlobal("browser", { runtime: { sendMessage } });
    try {
      const send = pageDeliver(() => undefined);
      const items = Array.from({ length: 5 }, (_, i) => ({
        key: String(i),
        name: "John Smith",
        campus: null,
        subject: null,
      }));
      send({ items });
      send({ items });
      await new Promise((resolve) => setImmediate(resolve));
      expect(sendMessage).toHaveBeenCalledTimes(5);
      send({ items: items.slice(0, 1) });
      expect(sendMessage).toHaveBeenCalledTimes(6);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("routes a reply arriving during a replacement read without requesting it twice", async () => {
    const window = mount("John Smith", "HISTORY");
    const local = memoryLocal();
    const deliver = vi.fn();
    const session = await shown(window, local, deliver);
    const key = keyFor("John Smith", "HISTORY");
    local.get = async () => {
      session.applyReply({ cacheVersion: 1, results: { [key]: rated() } });
      return {};
    };
    window.document.getElementById("searchResultsParent")!.innerHTML = grid(
      "John Smith",
      "HISTORY",
    );
    await window.happyDOM.waitUntilComplete();
    expect(chip(window).textContent).toContain("4.5");
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("keeps not_listed for 24 hours and does not store unavailable", async () => {
    const key = keyFor("John Smith", "HISTORY");
    const local = memoryLocal();
    const messages: RatingsQueryMessage[] = [];
    const window = mount("John Smith", "HISTORY");
    const session = await shown(window, local, (message) =>
      messages.push(message),
    );
    const before = Date.now();
    session.applyReply({
      cacheVersion: 1,
      results: { [key]: notListedResult() },
    });
    const after = Date.now();

    expect(chip(window).textContent).toContain("Not Listed");
    expect(local.sets).toHaveLength(1);
    const stored = local.values[key] as { expiresAt: number };
    expect(stored.expiresAt).toBeGreaterThanOrEqual(
      before + TTL_SHORT_SECONDS * 1000,
    );
    expect(stored.expiresAt).toBeLessThanOrEqual(
      after + TTL_SHORT_SECONDS * 1000,
    );

    const parent = window.document.getElementById("searchResultsParent");
    if (parent === null) throw new Error("parent missing");
    parent.innerHTML = grid("John Smith", "HISTORY");
    await window.happyDOM.waitUntilComplete();
    expect(chip(window).textContent).toContain("Not Listed");
    expect(messages).toHaveLength(1);

    const again = memoryLocal();
    const second = mount("John Smith", "HISTORY");
    const missed = await shown(second, again, () => undefined);
    missed.applyReply({
      cacheVersion: 1,
      results: { [key]: unavailableResult() },
    });
    expect(chip(second).textContent).toContain("Ratings Unavailable");
    expect(again.sets).toEqual([]);

    const expired = memoryLocal({
      [key]: { result: notListedResult(), expiresAt: Date.now() - 1 },
    });
    const expiredMessages: RatingsQueryMessage[] = [];
    const cold = mount("John Smith", "HISTORY");
    await shown(cold, expired, (message) => expiredMessages.push(message));
    expect(chip(cold).textContent).toBe("");
    expect(expiredMessages).toHaveLength(1);
  });

  it("does not surface a rejected version check after the extension context is gone", async () => {
    const previous = (globalThis as { chrome?: unknown }).chrome;
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => {
      rejections.push(reason);
    };
    process.on("unhandledRejection", onRejection);
    (globalThis as { chrome: unknown }).chrome = {
      runtime: {
        sendMessage: () =>
          Promise.reject(new Error("Extension context invalidated.")),
      },
    };
    try {
      const wake = pageWake();
      if (wake === undefined) throw new Error("wake missing");
      wake();
      await new Promise((resolve) => setImmediate(resolve));
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
      if (previous === undefined)
        delete (globalThis as { chrome?: unknown }).chrome;
      else (globalThis as { chrome: unknown }).chrome = previous;
    }
  });
});
