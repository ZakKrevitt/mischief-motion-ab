// Offline tests for step 1 (experiment, loops) and step 2 (assignment, counting, stats, server).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import type { MischiefRequest, MischiefResult, VideoJob } from "../src/mischief.ts";
import { compare, normalCdf, twoProportionZ, MIN_VISITORS } from "../src/ab/stats.ts";
import { createAbHandler, parseCookies, summarize } from "../src/ab/handler.ts";
import { MemoryCounters, FileCounters } from "../src/ab/counters.ts";
import { buildExperiment, experimentId, readExperiment, type Experiment } from "../src/app/experiment.ts";
import { hasFfmpeg, loopArgs, makeLoop, videoSeconds } from "../src/app/loop.ts";
import { pickVariants, VARIANTS } from "../src/app/variants.ts";
import { createApp } from "../src/app/server.ts";

// Stats

test("normalCdf matches known values", () => {
  assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(normalCdf(1.959964) - 0.975) < 1e-6);
  assert.ok(Math.abs(normalCdf(-1.644854) - 0.05) < 1e-6);
});

test("two-proportion z-test matches a worked example", () => {
  // 120 of 2000 against 160 of 2000: pooled p = 0.07, z = 2.479, p = 0.0132.
  const { z, p } = twoProportionZ({ visitors: 2000, clickers: 120 }, { visitors: 2000, clickers: 160 });
  assert.ok(Math.abs(z - 2.479) < 0.001, `z ${z}`);
  assert.ok(Math.abs(p - 0.0132) < 0.0005, `p ${p}`);
});

test("too few visitors or clicks gives no verdict", () => {
  assert.equal(compare({ visitors: MIN_VISITORS - 1, clickers: 10 }, { visitors: 500, clickers: 50 }, 1).verdict, "too-few");
  assert.equal(compare({ visitors: 500, clickers: 3 }, { visitors: 500, clickers: 50 }, 1).verdict, "too-few");
  assert.equal(compare({ visitors: 500, clickers: 20 }, { visitors: 500, clickers: 498 }, 1).verdict, "too-few");
});

test("Bonferroni: the same data can win against one variant and not against four", () => {
  const control = { visitors: 2000, clickers: 120 };
  const variant = { visitors: 2000, clickers: 160 };
  assert.equal(compare(control, variant, 1).verdict, "better");
  const four = compare(control, variant, 4);
  assert.equal(four.verdict, "no-difference");
  assert.equal(four.alpha, 0.0125);
  assert.equal(compare(variant, control, 1).verdict, "worse");
});

// Variants

test("pickVariants keeps order and refuses unknown or repeated ids", () => {
  assert.deepEqual(pickVariants(["turntable", "push-in"]).map((v) => v.id), ["turntable", "push-in"]);
  assert.throws(() => pickVariants(["nope"]), /Unknown variant/);
  assert.throws(() => pickVariants(["glint", "glint"]), /twice/);
  assert.throws(() => pickVariants([]), /at least one/);
  assert.equal(VARIANTS.length, 10);
  assert.ok(VARIANTS.every((v) => v.prompt.length > 20));
});

// Handler

function experiment(arms = ["push-in", "turntable"]): Experiment {
  return {
    id: "fur-bottle",
    name: "Fur bottle",
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    settings: { duration: 3, resolution: "480p", fill: "auto", loop: "pingpong" },
    poster: "frame.jpg",
    arms: [
      { id: "still", label: "Still image", kind: "still", src: "frame.jpg", bytes: 40_000 },
      ...arms.map((a) => ({ id: a, label: a, kind: "video" as const, src: `${a}.mp4`, bytes: 300_000 })),
      { id: "glint", label: "Glint", kind: "video" as const, status: "failed" as const, error: "provider error" },
    ],
    totals: null,
  };
}

function handlerFor(e = experiment(), randoms: number[] = []) {
  const counters = new MemoryCounters();
  let i = 0;
  const handler = createAbHandler({ getExperiment: async (id) => (id === e.id ? e : null), counters, random: () => randoms[i++ % Math.max(1, randoms.length)] ?? 0 });
  return { handler, counters };
}

const cookieFrom = (res: Response, prev = "") =>
  [prev, ...res.headers.getSetCookie().map((c) => c.split(";")[0])].filter(Boolean).join("; ");

test("assigns an arm, sets a sticky cookie and counts the visitor once", async () => {
  const { handler, counters } = handlerFor(experiment(), [0.9]);
  const first = (await handler(new Request("http://x/ab/fur-bottle")))!;
  const body = (await first.json()) as any;
  assert.equal(body.arm, "turntable");
  assert.equal(body.src, "/experiments/fur-bottle/turntable.mp4");
  assert.equal(body.poster, "/experiments/fur-bottle/frame.jpg");
  const setCookie = first.headers.getSetCookie()[0]!;
  assert.match(setCookie, /^mab_fur-bottle=turntable; Path=\/; Max-Age=2592000; SameSite=Lax; HttpOnly$/);
  const cookie = cookieFrom(first);
  for (let n = 0; n < 3; n++) {
    const again = (await handler(new Request("http://x/ab/fur-bottle", { headers: { cookie } })))!;
    assert.equal(((await again.json()) as any).arm, "turntable");
    assert.equal(again.headers.getSetCookie().length, 0);
  }
  assert.equal(counters.data.get("fur-bottle:turntable:visitors"), 1);
  assert.equal(counters.data.get("fur-bottle:turntable:views"), 4);
});

test("never assigns an arm without media, and spreads visitors over the rest", async () => {
  const { handler } = handlerFor(experiment(), [0, 0.34, 0.67, 0.99]);
  const arms = new Set<string>();
  for (let n = 0; n < 4; n++) arms.add(((await (await handler(new Request("http://x/ab/fur-bottle")))!.json()) as any).arm);
  assert.deepEqual([...arms].sort(), ["push-in", "still", "turntable"]);
});

test("a cookie for an arm that no longer exists gets a new arm", async () => {
  const { handler, counters } = handlerFor(experiment(), [0]);
  const res = (await handler(new Request("http://x/ab/fur-bottle", { headers: { cookie: "mab_fur-bottle=glint" } })))!;
  assert.equal(((await res.json()) as any).arm, "still");
  assert.equal(counters.data.get("fur-bottle:still:visitors"), 1);
});

test("prefetches are not counted", async () => {
  const { handler, counters } = handlerFor();
  await handler(new Request("http://x/ab/fur-bottle", { headers: { "sec-purpose": "prefetch" } }));
  assert.equal(counters.data.size, 0);
});

test("clicks: every click is logged, each visitor counts once as a clicker", async () => {
  const { handler, counters } = handlerFor(experiment(), [0]);
  const first = (await handler(new Request("http://x/ab/fur-bottle")))!;
  let cookie = cookieFrom(first);
  const click1 = (await handler(new Request("http://x/ab/fur-bottle/click", { method: "POST", headers: { cookie } })))!;
  assert.equal(click1.status, 200);
  cookie = cookieFrom(click1, cookie);
  await handler(new Request("http://x/ab/fur-bottle/click", { method: "POST", headers: { cookie } }));
  assert.equal(counters.data.get("fur-bottle:still:clicks"), 2);
  assert.equal(counters.data.get("fur-bottle:still:clickers"), 1);
  const orphan = (await handler(new Request("http://x/ab/fur-bottle/click", { method: "POST" })))!;
  assert.equal(orphan.status, 409);
});

test("results report rates, the test and a summary", async () => {
  const { handler, counters } = handlerFor();
  const set = (arm: string, visitors: number, clickers: number) => {
    counters.data.set(`fur-bottle:${arm}:visitors`, visitors);
    counters.data.set(`fur-bottle:${arm}:clickers`, clickers);
  };
  set("still", 2000, 60);
  set("push-in", 2000, 110);
  set("turntable", 40, 2);
  const r = (await (await handler(new Request("http://x/ab/fur-bottle/results")))!.json()) as any;
  assert.deepEqual(r.arms.map((a: any) => a.id), ["still", "push-in", "turntable"], "the failed arm is left out");
  assert.equal(r.arms[0].comparison, null);
  assert.equal(r.arms[1].comparison.verdict, "better");
  assert.equal(r.arms[1].comparison.alpha, 0.025);
  assert.equal(r.arms[2].comparison.verdict, "too-few");
  assert.match(r.test, /Two-proportion z-test/);
  assert.match(r.summary, /push-in gets more clicks than the still \(5\.5% against 3\.0%\)/);
});

test("summaries for the other outcomes", () => {
  const arm = (id: string, verdict: any, rate = 0.03) => ({ id, label: id, kind: "video" as const, bytes: 1, visitors: 1, clickers: 0, views: 1, clicks: 0, rate, comparison: { difference: 0, z: null, p: null, alpha: 0.05, verdict, reason: "" } });
  const still = { ...arm("still", "too-few"), kind: "still" as const, comparison: null };
  assert.match(summarize([still, arm("a", "too-few"), arm("b", "too-few")]), /Too few visitors/);
  assert.match(summarize([still, arm("a", "worse")]), /Every variant gets fewer clicks/);
  assert.match(summarize([still, arm("a", "worse"), arm("b", "too-few")]), /No variant beats the still yet\. a does worse\. 1 still has too few visitors\./);
  assert.match(summarize([still]), /Only the still/);
});

test("unknown experiments, bad ids and other routes", async () => {
  const { handler } = handlerFor();
  assert.equal((await handler(new Request("http://x/ab/nope")))!.status, 404);
  assert.equal((await handler(new Request("http://x/ab/..%2Fsecret")))!.status, 404);
  assert.equal((await handler(new Request("http://x/ab/fur-bottle/click")))!.status, 405);
  assert.equal(await handler(new Request("http://x/other")), null, "not ours: returns null so the host can route it");
});

test("parseCookies reads a header", () => {
  assert.deepEqual(parseCookies("a=1; mab_x=push-in;bad; c=%20d"), { a: "1", mab_x: "push-in", c: " d" });
  assert.deepEqual(parseCookies(null), {});
});

test("FileCounters keeps counts across instances", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mab-counts-"));
  const file = join(dir, "counts.json");
  const a = new FileCounters(file);
  await Promise.all([a.incr("x"), a.incr("x"), a.incr("y")]);
  const b = new FileCounters(file);
  assert.deepEqual(await b.getMany(["x", "y", "z"]), { x: 2, y: 1, z: 0 });
  await rm(dir, { recursive: true });
});

// Step 1: experiment folder

async function productPhoto(): Promise<Uint8Array> {
  const block = await sharp({ create: { width: 300, height: 400, channels: 3, background: "#2f4fb5" } }).png().toBuffer();
  return new Uint8Array(
    await sharp({ create: { width: 600, height: 800, channels: 3, background: "#f4c6d0" } })
      .composite([{ input: block, left: 150, top: 200 }])
      .jpeg()
      .toBuffer(),
  );
}

function fakeGenerate() {
  const requests: MischiefRequest[] = [];
  const generate = async (req: MischiefRequest, opts: { onUpdate?: (j: VideoJob) => void } = {}): Promise<MischiefResult> => {
    requests.push(req);
    opts.onUpdate?.({ id: `job-${requests.length}`, polling_url: "", status: "pending" });
    return { job: { id: `job-${requests.length}`, polling_url: "", status: "completed" }, video: new Uint8Array([1, 2, 3]), costUsd: 0.015, estimatedCostUsd: 0.015, wallTimeMs: 1, request: { prompt: req.prompt, duration: 3, resolution: "480p" } };
  };
  return { generate, requests };
}

test("an image model's 16:9 (1376x768) is cropped to the frame, not padded", async () => {
  const { toWideFrame } = await import("../src/app/canvas.ts");
  const wide = new Uint8Array(await sharp({ create: { width: 1376, height: 768, channels: 3, background: "#f4c6d0" } }).jpeg().toBuffer());
  const frame = await toWideFrame(wide, { resolution: "480p" });
  assert.equal(frame.fill, "none");
  const square = await productPhoto();
  assert.notEqual((await toWideFrame(square, { resolution: "480p" })).fill, "none");
});

test("experimentId makes a safe folder name", () => {
  assert.equal(experimentId("Fur Bottle.PNG"), "fur-bottle");
  assert.equal(experimentId("../../etc/passwd"), "etc-passwd");
  assert.throws(() => experimentId("..."), /letter or digit/);
});

test("builds an experiment: a 16:9 control frame, one clip per variant, all from the same frame", async () => {
  const root = await mkdtemp(join(tmpdir(), "mab-exp-"));
  const fake = fakeGenerate();
  const looped: string[] = [];
  const e = await buildExperiment({
    image: await productPhoto(),
    name: "Fur bottle",
    variants: ["push-in", "glint"],
    root,
    generate: fake.generate,
    makeLoop: async (input, output) => {
      looped.push(output);
      await import("node:fs/promises").then((fs) => fs.copyFile(input, output));
    },
  });
  const dir = join(root, "fur-bottle");
  const meta = await sharp(join(dir, "frame.jpg")).metadata();
  assert.equal(`${meta.width}x${meta.height}`, "832x480");
  const frame = new Uint8Array(await readFile(join(dir, "frame.jpg")));
  assert.equal(fake.requests.length, 2);
  for (const r of fake.requests) assert.deepEqual(new Uint8Array(r.image as Uint8Array), frame, "every clip starts from the control frame");
  assert.deepEqual(e.arms.map((a) => [a.id, a.kind, a.src]), [
    ["still", "still", "frame.jpg"],
    ["push-in", "video", "push-in.mp4"],
    ["glint", "video", "glint.mp4"],
  ]);
  assert.equal(looped.length, 2);
  assert.equal(e.totals!.costUsd, 0.03);
  assert.deepEqual((await readExperiment(dir)).arms.length, 3);

  // Again: nothing is paid for, and the loops are not rebuilt.
  const again = fakeGenerate();
  const e2 = await buildExperiment({ image: await productPhoto(), name: "Fur bottle", variants: ["push-in", "glint"], root, generate: again.generate, makeLoop: async () => assert.fail("no relooping of reused clips") });
  assert.equal(again.requests.length, 0);
  assert.equal(e2.totals!.cached, 2);
  assert.equal(e2.createdAt, e.createdAt);
  await rm(root, { recursive: true });
});

test("a dry run writes the frame and sends nothing", async () => {
  const root = await mkdtemp(join(tmpdir(), "mab-dry-"));
  const fake = fakeGenerate();
  const e = await buildExperiment({ image: await productPhoto(), name: "dry", variants: ["push-in"], root, dryRun: true, generate: fake.generate });
  assert.equal(fake.requests.length, 0);
  assert.ok(existsSync(join(root, "dry", "frame.jpg")));
  assert.equal(e.arms[1]!.src, undefined);
  await rm(root, { recursive: true });
});

test("when looping fails the raw clip is served and the reason kept", async () => {
  const root = await mkdtemp(join(tmpdir(), "mab-noloop-"));
  const e = await buildExperiment({ image: await productPhoto(), name: "x", variants: ["push-in"], root, generate: fakeGenerate().generate, makeLoop: async () => { throw new Error("ffmpeg: not found"); } });
  assert.equal(e.arms[1]!.src, "push-in.mp4");
  assert.match(e.arms[1]!.error!, /Served without a loop: ffmpeg: not found/);
  await rm(root, { recursive: true });
});

test("loopArgs builds the two filters", () => {
  assert.match(loopArgs("a.mp4", "b.mp4", "pingpong", 3.06).join(" "), /reverse,trim=start_frame=1/);
  const xf = loopArgs("a.mp4", "b.mp4", "crossfade", 3.06).join(" ");
  assert.match(xf, /xfade=transition=fade:duration=0\.5:offset=2\.060/);
  assert.throws(() => loopArgs("a", "b", "crossfade", 0.8), /too short/);
});

test("real loops with ffmpeg: ping-pong doubles the clip, crossfade shortens it by the fade", { skip: !(await hasFfmpeg()) && "ffmpeg not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "mab-ffmpeg-"));
  const clip = join(dir, "clip.mp4");
  // A stand-in for a mischief clip: 3.0625 s (49 frames) at 16 fps, 832x480.
  execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=832x480:rate=16", "-frames:v", "49", "-pix_fmt", "yuv420p", clip]);
  await makeLoop(clip, join(dir, "pp.mp4"), "pingpong");
  await makeLoop(clip, join(dir, "xf.mp4"), "crossfade");
  const pp = await videoSeconds(join(dir, "pp.mp4"));
  const xf = await videoSeconds(join(dir, "xf.mp4"));
  assert.ok(Math.abs(pp - 6.06) < 0.15, `ping-pong ${pp}`);
  assert.ok(Math.abs(xf - 2.56) < 0.15, `crossfade ${xf}`);
  await rm(dir, { recursive: true });
});

// The local server

test("server: product page, A/B routes, media, and no access to counts or the job ledger", async () => {
  const root = await mkdtemp(join(tmpdir(), "mab-server-"));
  await buildExperiment({ image: await productPhoto(), name: "Fur bottle", variants: ["push-in"], root, generate: fakeGenerate().generate, makeLoop: async (i, o) => { await import("node:fs/promises").then((fs) => fs.copyFile(i, o)); } });
  const { server } = createApp({ root, counters: new MemoryCounters(), random: () => 0.99 });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    assert.match(await (await fetch(`${base}/`)).text(), /<html/);
    assert.match(await (await fetch(`${base}/results.html`)).text(), /<html/);
    const list = (await (await fetch(`${base}/ab`)).json()) as any;
    assert.deepEqual(list.experiments, [{ id: "fur-bottle", name: "Fur bottle", arms: 2 }]);
    const assign = await fetch(`${base}/ab/fur-bottle`);
    const body = (await assign.json()) as any;
    assert.equal(body.arm, "push-in");
    assert.equal(assign.headers.getSetCookie().length, 1);
    const media = await fetch(`${base}${body.src}`, { headers: { range: "bytes=0-1" } });
    assert.equal(media.status, 206);
    const cookie = assign.headers.getSetCookie()[0]!.split(";")[0]!;
    const click = await fetch(`${base}/ab/fur-bottle/click`, { method: "POST", headers: { cookie } });
    assert.equal(click.status, 200);
    const results = (await (await fetch(`${base}/ab/fur-bottle/results`)).json()) as any;
    assert.equal(results.arms.find((a: any) => a.id === "push-in").clickers, 1);
    assert.equal((await fetch(`${base}/experiments/fur-bottle/clips/jobs.json`)).status, 404);
    assert.equal((await fetch(`${base}/experiments/fur-bottle/experiment.json`)).status, 404);
    assert.equal((await fetch(`${base}/experiments/counts.json`)).status, 404);
    assert.equal((await fetch(`${base}/experiments/..%2F..%2Fpackage.json`)).status, 404);
  } finally {
    server.close();
    await rm(root, { recursive: true });
  }
});


test("concurrent first increments preserve every existing and new count", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ab-cold-"));
  const file = join(dir, "counts.json");
  const initial = new FileCounters(file);
  await initial.incr("views");
  const counters = new FileCounters(file);
  await Promise.all(Array.from({ length: 30 }, () => counters.incr("views")));
  assert.equal((await new FileCounters(file).getMany(["views"])).views, 31);
});
