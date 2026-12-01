/**
 * Sends fake visitors through the A/B handler, to see the results page fill in and to get a feel
 * for how many visitors a test needs. Free: nothing leaves your machine.
 *
 *   npm run simulate -- fur-hot-water-bottle --visitors 4000 --rates still=0.03,push-in=0.045
 *
 * Arms not named in --rates click at the still's rate. Counts go to experiments/counts.json, the
 * file the local server reads, so the results page shows them. Do not run it against a live test:
 * --reset clears this experiment's counts first, and without it the fake visitors add to the real ones.
 */

import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createAbHandler } from "../src/ab/handler.ts";
import { FileCounters } from "../src/ab/counters.ts";
import { readExperiment } from "../src/app/experiment.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    visitors: { type: "string", default: "2000" },
    rates: { type: "string", default: "" },
    reset: { type: "boolean", default: false },
  },
});
const id = positionals[0];
if (!id || !existsSync(join("experiments", id, "experiment.json"))) {
  console.error("Usage: npm run simulate -- <experiment id> [--visitors 2000] [--rates still=0.03,push-in=0.045]");
  process.exit(1);
}
const countsFile = join("experiments", "counts.json");
if (values.reset && existsSync(countsFile)) {
  const all = JSON.parse(await readFile(countsFile, "utf8")) as Record<string, number>;
  for (const k of Object.keys(all)) if (k.startsWith(`${id}:`)) delete all[k];
  await writeFile(countsFile, JSON.stringify(all, null, 2) + "\n");
}

const e = await readExperiment(join("experiments", id));
const rates: Record<string, number> = Object.fromEntries(
  values.rates.split(",").filter(Boolean).map((p) => {
    const [arm, r] = p.split("=");
    return [arm!.trim(), Number(r)];
  }),
);
const base = rates.still ?? 0.03;
const handler = createAbHandler({ getExperiment: async () => e, counters: new FileCounters(countsFile) });

const n = Number(values.visitors);
for (let v = 0; v < n; v++) {
  const res = (await handler(new Request(`http://local/ab/${id}`)))!;
  const { arm } = (await res.json()) as { arm: string };
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  if (Math.random() < (rates[arm] ?? base)) {
    await handler(new Request(`http://local/ab/${id}/click`, { method: "POST", headers: { cookie } }));
  }
}
const results = (await (await handler(new Request(`http://local/ab/${id}/results`)))!.json()) as any;
for (const a of results.arms) {
  console.log(`${a.label.padEnd(16)} ${String(a.visitors).padStart(6)} visitors  ${(a.rate * 100).toFixed(2)}%  ${a.comparison ? `${a.comparison.verdict}: ${a.comparison.reason}` : "control"}`);
}
console.log(results.summary);
