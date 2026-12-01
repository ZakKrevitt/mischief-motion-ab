/**
 * Step 1 from the command line: one product photo to an experiment with motion variants.
 *
 *   npm run test-run -- samples/fur-bottle.png                         3 variants, 3 s at 480p, ping-pong loops
 *   npm run test-run -- photo.jpg --name "Blue lamp" --variants push-in,orbit,glint,float
 *   npm run test-run -- photo.jpg --dry-run                            frame and price only, free, no key
 *   npm run test-run -- photo.jpg --loop crossfade --duration 5 --resolution 720p
 *   npm run test-run -- photo.jpg --retry-failed                       pay again for clips that failed before
 *
 * Writes experiments/<name>/. Running it again with the same name reuses every finished clip and
 * resumes any job that was submitted but not saved, so it never pays twice.
 */

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { parseArgs } from "node:util";
import { DURATIONS, RESOLUTIONS, type Duration, type Resolution } from "../src/mischief.ts";
import type { Fill } from "../src/app/canvas.ts";
import { buildExperiment, formatTotals, planExperiment } from "../src/app/experiment.ts";
import { hasFfmpeg, LOOP_MODES, type LoopMode } from "../src/app/loop.ts";
import { DEFAULT_VARIANTS, VARIANTS } from "../src/app/variants.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: "string" },
    variants: { type: "string", default: DEFAULT_VARIANTS.join(",") },
    duration: { type: "string", default: "3" },
    resolution: { type: "string", default: "480p" },
    fill: { type: "string", default: "auto" },
    loop: { type: "string", default: "pingpong" },
    "dry-run": { type: "boolean", default: false },
    "retry-failed": { type: "boolean", default: false },
  },
});

const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

const imagePath = positionals[0];
if (!imagePath) fail(`Usage: npm run test-run -- <product photo> [--variants ${DEFAULT_VARIANTS.join(",")}] [--dry-run]\nVariants: ${VARIANTS.map((v) => v.id).join(", ")}`);
if (!existsSync(imagePath!)) fail(`${imagePath} not found. No photo yet? npm run make-still makes the sample one.`);
const duration = Number(values.duration) as Duration;
const resolution = values.resolution as Resolution;
const loop = values.loop as LoopMode;
if (!DURATIONS.includes(duration)) fail(`--duration must be ${DURATIONS.join(" or ")}.`);
if (!RESOLUTIONS.includes(resolution)) fail(`--resolution must be ${RESOLUTIONS.join(" or ")}.`);
if (!["auto", "color", "blur"].includes(values.fill)) fail("--fill must be auto, color or blur.");
if (!LOOP_MODES.includes(loop)) fail(`--loop must be ${LOOP_MODES.join(", ")}.`);
const dryRun = values["dry-run"];
if (!dryRun && !process.env.OPENROUTER_API_KEY) fail("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key, or pass --dry-run.");
if (!dryRun && loop !== "none" && !(await hasFfmpeg())) console.warn("ffmpeg not found: clips will be served without a loop. Install ffmpeg, or pass --loop none.");

const opts = {
  image: new Uint8Array(await readFile(imagePath!)),
  name: values.name ?? basename(imagePath!, extname(imagePath!)),
  variants: values.variants.split(",").map((s) => s.trim()).filter(Boolean),
  duration,
  resolution,
  fill: values.fill as Fill,
  loop,
  retryFailed: values["retry-failed"],
};

const plan = await planExperiment(opts);
console.log(`${plan.dir}: the still plus ${plan.specs.length} motion variants, ${duration} s at ${resolution}`);
for (const s of plan.specs) console.log(`  ${s.key.padEnd(12)} ${s.prompt}`);
console.log(
  `${plan.price.toPay} clips to pay for (${plan.price.cached} already made or submitted), about $${plan.price.totalUsd.toFixed(3)}`,
);
if (dryRun) {
  await buildExperiment({ ...opts, dryRun: true });
  console.log(`dry run: wrote ${plan.dir}/frame.jpg, the 16:9 still every clip starts from. Nothing was sent.`);
  process.exit(0);
}

const e = await buildExperiment({
  ...opts,
  onClip: (r) => {
    if (r.status === "done") console.log(`  made     ${r.key}: ${r.costIsEstimate ? "~" : ""}$${r.costUsd.toFixed(4)}, ${((r.wallTimeMs ?? 0) / 1000).toFixed(1)} s`);
    else if (r.status === "cached") console.log(`  reused   ${r.key} (no charge)`);
    else if (r.status === "failed" || r.status === "skipped") console.log(`  ${r.status.padEnd(8)} ${r.key}: ${r.error}`);
  },
});
console.log(`\nsaved ${plan.dir}/experiment.json`);
console.log(formatTotals(e.totals!));
console.log("Next: npm run dev, then open the product page and the results page.");
if (e.totals!.failed) process.exitCode = 1;
