// Exercise the real observer and DOM in both engines, without network traffic.
import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { build } from "esbuild";
import { chromium, firefox } from "@playwright/test";

// Optional argument: compare the working tree to a local Git revision.
const revision = process.argv[2];
const bundles = [];
for (const ref of revision ? [revision, null] : [null]) {
  const bundle = await build({
    plugins: ref
      ? [
          {
            name: "baseline",
            setup(builder) {
              builder.onLoad({ filter: /\.ts$/ }, ({ path }) => ({
                contents: execFileSync("git", [
                  "show",
                  ref + ":" + relative(process.cwd(), path),
                ]),
                loader: "ts",
              }));
            },
          },
        ]
      : [],
    stdin: {
      resolveDir: process.cwd(),
      contents: `export { observeGrid } from "./extension/src/grid";
      export { notListedResult } from "./shared/src/contract";`,
    },
    bundle: true,
    format: "iife",
    globalName: "fixture",
    write: false,
  });
  bundles.push({
    label: ref ?? "working tree",
    code: bundle.outputFiles[0].text,
  });
}

async function measure() {
  const root = document.body;
  const instructor = (name) =>
    `<a class="instructor-contact-link">${name}</a><br>`;
  const names =
    "Smith Jones Wong Baker Brown Allen Adams Foster Ford Shaw Stone King Scott Lewis Harris Mason Davis Young Moore White Green Clark Taylor Martin".split(
      " ",
    );
  root.innerHTML = `<table class="grid"><thead><tr><th>Instructor</th><th>Campus</th></tr></thead>
    <tbody>${Array.from(
      { length: 100 },
      (_, i) =>
        `<tr><td>${instructor("Ann " + names[i % names.length])}</td><td>Queens</td></tr>`,
    ).join("")}</tbody></table>`;
  const rows = root.querySelectorAll("tbody tr");
  let keysRead = 0,
    posts = 0;
  const local = {
    async get(keys) {
      keysRead += keys.length;
      const entry = {
        result: fixture.notListedResult(),
        expiresAt: Date.now() + 60000,
      };
      return Object.fromEntries(keys.map((key) => [key, entry]));
    },
  };
  // Drain each frame explicitly. Measure the whole edit, observer and paint
  // together without idle time between display refreshes or timer rounding per row.
  let scheduled;
  const host = {
    MutationObserver,
    requestAnimationFrame(scan) {
      scheduled = scan;
      return 1;
    },
  };
  const frame = async () => {
    await Promise.resolve();
    const scan = scheduled;
    scheduled = undefined;
    scan();
    await Promise.resolve();
    await Promise.resolve();
  };
  const watch = fixture.observeGrid(root, 1, host, local, () => posts++);
  await frame();
  keysRead = 0;
  const start = performance.now();
  for (let i = 0; i < 200; i++) {
    const cell = rows[i % rows.length].cells[0];
    cell.innerHTML = instructor("Ann " + names[(i + 1) % names.length]);
    await frame();
    if (!cell.textContent.includes("Not Listed")) throw Error("Missing rating");
  }
  const work = performance.now() - start;
  watch.disconnect();
  if (posts || root.querySelectorAll(".rspr-chip").length !== rows.length)
    throw Error("Unexpected requests or duplicate chips");
  return { work, keysRead };
}

for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    const runs = new Map(bundles.map(({ label }) => [label, []]));
    for (let i = 0; i < 5; i++) {
      for (const { label, code } of bundles) {
        const page = await browser.newPage();
        await page.addScriptTag({ content: code });
        runs.get(label).push(await page.evaluate(measure));
        await page.close();
      }
    }
    for (const [label, samples] of runs) {
      samples.sort((a, b) => a.work - b.work);
      console.log(
        engine.name(),
        label,
        samples[2],
        samples.map((s) => s.work.toFixed(1)),
      );
    }
  } finally {
    await browser.close();
  }
}
