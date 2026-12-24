// Run from the repo root. No production traffic. Use --baseline when measuring the original revision.
import { build } from "esbuild";
import { chromium, firefox } from "@playwright/test";

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import { runContentScript } from "./extension/src/content-script";
      import { pageDeliver } from "./extension/src/paint";
      import { fetchRatings } from "./extension/src/service-worker";
      import { handleCachedRatings } from "./worker/src/edge";
      import { SCHOOL_IDS } from "./shared/src/contract";
      Object.assign(window, { runContentScript, pageDeliver, fetchRatings, handleCachedRatings, SCHOOL_IDS });
    `,
  },
  bundle: true, write: false,
});

async function measure(warm) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const counts = { posts: 0, reads: 0, writes: 0, upstream: 0 };
  const surnames = "Smith Jones Wong Baker Brown Allen Adams Foster Ford Shaw Stone King Scott Lewis Harris Mason Davis Young Moore White Green Clark Taylor Martin".split(" ");
  const names = surnames.map(last => "Ann " + last);
  document.body.innerHTML = `<div id="searchResultsParent"><table class="grid">
    <thead><tr><th>Instructor</th><th>Campus</th></tr></thead>
    <tbody>${names.map(name => `<tr><td><a class="instructor-contact-link">${name}</a><br></td><td>Queens</td></tr>`).join("")}</tbody></table></div>`;
  const local = {
    async get(keys) { return Object.fromEntries(keys.map(key => [key, undefined])); },
    async set() {},
  };
  const storage = { get: async key => ({ [key]: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" }), set: async () => {} };
  const kv = new Map();
  const env = {
    cacheVersion: 1, rmpToken: "fixture",
    RATINGS: {
      async getWithMetadata(keys) {
        counts.reads += keys.length;
        await wait(15);
        return new Map(keys.map(key => [key, {value: kv.get(key) ?? null}]));
      },
      async get(key) { counts.reads++; await wait(15); return kv.get(key) ?? null; },
      async put(key, value) { counts.writes++; await wait(15); kv.set(key, value); },
    },
  };
  window.fetch = async (_, init) => {
    counts.upstream++;
    await wait(60);
    const { variables } = JSON.parse(init.body);
    const data = {};
    for (const key of Object.keys(variables).filter(k => k.startsWith("query"))) {
      const lastName = variables[key].text;
      const node = { firstName: "Ann", lastName, legacyId: surnames.indexOf(lastName) + 1,
        school: { legacyId: SCHOOL_IDS.queens }, numRatings: 20, avgRating: 4.5 };
      data[key.replace("query", "search")] = {
        teachers: { edges: [{node}], pageInfo: {hasNextPage:false} },
      };
    }
    return Response.json({data});
  };
  const post = async (url, init) => {
    counts.posts++;
    await wait(20);
    return handleCachedRatings(new Request(url, init), env);
  };
  window.browser = { runtime: { sendMessage: ({items}) => fetchRatings(items, storage, storage, post) } };
  if (warm) {
    // Seed through the real matching and serialization path.
    for (let i = 0; i < names.length; i += 6) {
      await fetchRatings(names.slice(i, i+6).map(name => ({name, key:name, campus:"Queens", subject:null})), storage, storage, post);
    }
    for (const key in counts) counts[key] = 0;
  }
  const start = performance.now();
  let first;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(document.body.innerText)), 10000);
    const observer = new MutationObserver(() => {
      const links = document.querySelectorAll(".rspr-chip a").length;
      if (links) first ??= performance.now() - start;
      if (links !== names.length) return;
      clearTimeout(timeout);
      observer.disconnect();
      resolve({ first, last: performance.now() - start, ...counts });
    });
    observer.observe(document.body, {childList:true, subtree:true});
    const session = runContentScript(document, "8103", window, undefined, local,
      pageDeliver(reply => session.applyReply(reply)));
  });
}

const expectedPosts = process.argv.includes("--baseline") ? 24 : 4;
for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    for (const warm of [false, true]) {
      const runs = [];
      for (let i = 0; i < 3; i++) {
        const page = await browser.newPage();
        await page.addScriptTag({content: outputFiles[0].text});
        runs.push(await page.evaluate(measure, warm));
        await page.close();
      }
      for (const run of runs) {
        if (run.posts !== 4 || run.reads !== 24 || run.upstream !== (warm ? 0 : expectedPosts) ||
            run.writes !== (warm ? 0 : 24)) {
          throw Error("Unexpected fixture usage " + JSON.stringify(run));
        }
      }
      const median = key => Math.round(runs.map(r => r[key]).sort((a,b) => a-b)[1]);
      console.log(engine.name(), warm ? "KV" : "cold",
        Object.fromEntries(Object.keys(runs[0]).map(key => [key, median(key)])));
    }
  } finally { await browser.close(); }
}
