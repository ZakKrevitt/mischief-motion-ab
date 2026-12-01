/**
 * Step 1, generate: one product photo in, one experiment folder out.
 *
 *   experiments/<id>/
 *     frame.jpg          the 16:9 still: the control arm, and the first frame of every clip
 *     clips/<v>.mp4      what mischief returned, plus jobs.json (the paid-job ledger)
 *     <v>.mp4            the looped clip the page serves
 *     experiment.json    arms, prompts, cost and wall time of each, file sizes
 *
 * The control is the same 16:9 frame the clips start from, so the only difference between arms
 * is the motion, not the crop. Running it again with the same id reuses every finished clip.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ClientOptions, Duration, MischiefRequest, MischiefResult, Resolution, VideoJob } from "../mischief.ts";
import { toWideFrame, type Fill } from "./canvas.ts";
import { formatTotals, priceClips, runClips, type BatchTotals, type ClipRecord, type ClipSpec } from "./clips.ts";
import { makeLoop, type LoopMode } from "./loop.ts";
import { pickVariants } from "./variants.ts";

export interface Arm {
  id: string;
  label: string;
  kind: "still" | "video";
  /** File inside the experiment folder. Missing for a variant whose clip failed. */
  src?: string;
  bytes?: number;
  prompt?: string;
  costUsd?: number;
  costIsEstimate?: boolean;
  wallTimeMs?: number | null;
  status?: ClipRecord["status"];
  error?: string;
}

export interface Experiment {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  settings: { duration: Duration; resolution: Resolution; fill: Fill; loop: LoopMode };
  poster: string;
  arms: Arm[];
  totals: BatchTotals | null;
}

export interface BuildOptions {
  image: Uint8Array;
  /** Used for the folder name and the page title. */
  name: string;
  variants: string[];
  duration?: Duration;
  resolution?: Resolution;
  fill?: Fill;
  loop?: LoopMode;
  root?: string;
  dryRun?: boolean;
  retryFailed?: boolean;
  signal?: AbortSignal;
  onClip?: (r: ClipRecord) => void;
  clientOptions?: ClientOptions;
  /** Injected in tests. */
  generate?: (req: MischiefRequest, opts: ClientOptions) => Promise<MischiefResult>;
  resume?: (job: VideoJob | string, opts?: ClientOptions) => Promise<Pick<MischiefResult, "job" | "video" | "costUsd" | "wallTimeMs">>;
  makeLoop?: typeof makeLoop;
}

export function experimentId(name: string): string {
  const slug = name.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  if (!slug) throw new Error("Give the experiment a name with at least one letter or digit.");
  return slug;
}

export async function planExperiment(opts: BuildOptions) {
  const { specs, dir } = await prepare(opts);
  return { dir, specs, price: await priceClips(specs, join(dir, "clips")) };
}

async function prepare(opts: BuildOptions) {
  const id = experimentId(opts.name);
  const dir = join(opts.root ?? "experiments", id);
  const duration = opts.duration ?? 3;
  const resolution = opts.resolution ?? "480p";
  const variants = pickVariants(opts.variants);
  await mkdir(join(dir, "clips"), { recursive: true });
  const frame = await toWideFrame(opts.image, { resolution, fill: opts.fill ?? "auto" });
  await writeFile(join(dir, "frame.jpg"), frame.jpeg);
  const specs: ClipSpec[] = variants.map((v) => ({ key: v.id, image: frame.jpeg, prompt: v.prompt, duration, resolution }));
  return { id, dir, duration, resolution, variants, specs, frame };
}

export async function buildExperiment(opts: BuildOptions): Promise<Experiment> {
  const { id, dir, duration, resolution, variants, specs } = await prepare(opts);
  const loop = opts.loop ?? "pingpong";
  const previous = await readExperiment(dir).catch(() => null);
  const now = new Date().toISOString();
  const experiment: Experiment = {
    id,
    name: opts.name,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    settings: { duration, resolution, fill: opts.fill ?? "auto", loop },
    poster: "frame.jpg",
    arms: [
      { id: "still", label: "Still image", kind: "still", src: "frame.jpg", bytes: (await stat(join(dir, "frame.jpg"))).size },
      ...variants.map((v): Arm => ({ id: v.id, label: v.label, kind: "video", prompt: v.prompt, status: "queued" })),
    ],
    totals: null,
  };
  if (opts.dryRun) {
    await save(dir, experiment);
    return experiment;
  }

  const { records, totals } = await runClips(specs, {
    dir: join(dir, "clips"),
    retryFailed: opts.retryFailed,
    signal: opts.signal,
    onUpdate: opts.onClip,
    clientOptions: opts.clientOptions,
    generate: opts.generate,
    resume: opts.resume,
  });

  const loopFn = opts.makeLoop ?? makeLoop;
  for (const rec of records) {
    const arm = experiment.arms.find((a) => a.id === rec.key)!;
    Object.assign(arm, {
      status: rec.status,
      costUsd: rec.costUsd,
      costIsEstimate: rec.costIsEstimate,
      wallTimeMs: rec.wallTimeMs,
      ...(rec.error ? { error: rec.error } : {}),
    });
    if (!rec.video) continue;
    const raw = join(dir, "clips", rec.video);
    const out = join(dir, `${rec.key}.mp4`);
    if (loop === "none") await copyFile(raw, out);
    else if (rec.status === "done" || !existsSync(out)) {
      try {
        await loopFn(raw, out, loop);
      } catch (err) {
        // No ffmpeg, or it failed: serve the raw clip rather than nothing, and say so.
        await copyFile(raw, out);
        arm.error = `Served without a loop: ${(err as Error).message.split("\n")[0]}`;
      }
    }
    arm.src = `${rec.key}.mp4`;
    arm.bytes = (await stat(out)).size;
  }
  experiment.totals = totals;
  await save(dir, experiment);
  return experiment;
}

export async function readExperiment(dir: string): Promise<Experiment> {
  return JSON.parse(await readFile(join(dir, "experiment.json"), "utf8")) as Experiment;
}

async function save(dir: string, e: Experiment) {
  await writeFile(join(dir, "experiment.json"), JSON.stringify(e, null, 2) + "\n");
}

export { formatTotals };
