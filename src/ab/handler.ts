/**
 * Step 2, serve: the A/B test as one fetch handler, `(Request) => Promise<Response>`.
 * It uses only web standards (Request, Response, URL, crypto), so the same code runs in the
 * local Node server, a Cloudflare Worker or a Vercel Edge Function.
 *
 *   GET  /ab                     the experiments
 *   GET  /ab/:id                 assign this visitor an arm (sticky cookie) and return its media
 *   POST /ab/:id/click           count a click for this visitor's arm
 *   GET  /ab/:id/results         counts, click rates and the test against the still
 *
 * Counting: a visitor is counted once per arm, the first time they are assigned, and counted
 * as a clicker once, the first time they click. Page views and raw clicks are kept too, but the
 * test uses visitors, because repeat views by one person are not independent trials.
 * Browser prefetches (Sec-Purpose: prefetch) are not counted.
 */

import { compare, rate, type Comparison } from "./stats.ts";
import type { Counters } from "./counters.ts";
import type { Arm, Experiment } from "../app/experiment.ts";

export interface AbOptions {
  /** Looks up an experiment by id. Return null for an unknown id. */
  getExperiment: (id: string) => Promise<Experiment | null>;
  listExperiments?: () => Promise<Experiment[]>;
  counters: Counters;
  /** Where experiment files are served from, such as "/experiments/" or a CDN origin. */
  mediaBase?: string;
  /** Path prefix for these routes. Default "/ab". */
  prefix?: string;
  /** Injected in tests. Returns a number in [0, 1). */
  random?: () => number;
  /** Cookie lifetime in days. Default 30. */
  cookieDays?: number;
}

export interface ArmResult {
  id: string;
  label: string;
  kind: Arm["kind"];
  bytes: number | null;
  visitors: number;
  clickers: number;
  views: number;
  clicks: number;
  rate: number;
  comparison: Comparison | null;
}

export const TEST_NAME = "Two-proportion z-test against the still, pooled, two-sided, alpha 0.05 split across the variants (Bonferroni)";

export function createAbHandler(opts: AbOptions) {
  const prefix = (opts.prefix ?? "/ab").replace(/\/$/, "");
  const mediaBase = opts.mediaBase ?? "/experiments/";
  const random = opts.random ?? (() => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32);
  const maxAge = Math.round((opts.cookieDays ?? 30) * 86_400);
  const c = opts.counters;

  const servable = (e: Experiment) => e.arms.filter((a) => a.src);
  const key = (exp: string, arm: string, what: "visitors" | "clickers" | "views" | "clicks") => `${exp}:${arm}:${what}`;

  async function results(e: Experiment) {
    const arms = servable(e);
    const keys = arms.flatMap((a) => (["visitors", "clickers", "views", "clicks"] as const).map((w) => key(e.id, a.id, w)));
    const n = await c.getMany(keys);
    const counts = arms.map((a) => ({
      arm: a,
      visitors: n[key(e.id, a.id, "visitors")] ?? 0,
      clickers: n[key(e.id, a.id, "clickers")] ?? 0,
      views: n[key(e.id, a.id, "views")] ?? 0,
      clicks: n[key(e.id, a.id, "clicks")] ?? 0,
    }));
    const control = counts.find((x) => x.arm.kind === "still");
    const variants = counts.filter((x) => x.arm.kind !== "still");
    const out: ArmResult[] = counts.map((x) => ({
      id: x.arm.id,
      label: x.arm.label,
      kind: x.arm.kind,
      bytes: x.arm.bytes ?? null,
      visitors: x.visitors,
      clickers: x.clickers,
      views: x.views,
      clicks: x.clicks,
      rate: rate(x),
      comparison: control && x !== control ? compare(control, x, variants.length) : null,
    }));
    return { id: e.id, name: e.name, test: TEST_NAME, arms: out, summary: summarize(out) };
  }

  return async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url);
    if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return null;
    const parts = url.pathname.slice(prefix.length).split("/").filter(Boolean);

    if (parts.length === 0 && req.method === "GET") {
      const list = (await opts.listExperiments?.()) ?? [];
      return json(200, { experiments: list.map((e) => ({ id: e.id, name: e.name, arms: servable(e).length })) });
    }

    const id = parts[0] ?? "";
    if (!/^[a-z0-9-]{1,48}$/.test(id)) return json(404, { error: "No such experiment." });
    const e = await opts.getExperiment(id);
    if (!e) return json(404, { error: "No such experiment." });
    const arms = servable(e);
    if (arms.length === 0) return json(409, { error: "This experiment has no media yet. Run step 1 first." });
    const cookies = parseCookies(req.headers.get("cookie"));
    const armCookie = `mab_${id}`;
    const clickCookie = `mab_${id}_c`;
    const current = arms.find((a) => a.id === cookies[armCookie]);

    if (parts.length === 1 && req.method === "GET") {
      const prefetch = /prefetch/i.test(req.headers.get("sec-purpose") ?? "") || /prefetch/i.test(req.headers.get("purpose") ?? "");
      const arm = current ?? arms[Math.min(arms.length - 1, Math.floor(random() * arms.length))]!;
      const headers = new Headers({ "Cache-Control": "private, no-store" });
      if (!prefetch) {
        if (!current) {
          await c.incr(key(id, arm.id, "visitors"));
          headers.append("Set-Cookie", cookie(armCookie, arm.id, maxAge));
        }
        await c.incr(key(id, arm.id, "views"));
      }
      return json(200, { experiment: id, arm: arm.id, kind: arm.kind, src: mediaBase + `${id}/${arm.src}`, poster: mediaBase + `${id}/${e.poster}` }, headers);
    }

    if (parts.length === 2 && parts[1] === "click" && req.method === "POST") {
      if (!current) return json(409, { error: "This visitor has no arm yet. Load the media first." });
      const headers = new Headers({ "Cache-Control": "no-store" });
      await c.incr(key(id, current.id, "clicks"));
      if (cookies[clickCookie] !== "1") {
        await c.incr(key(id, current.id, "clickers"));
        headers.append("Set-Cookie", cookie(clickCookie, "1", maxAge));
      }
      return json(200, { counted: true, arm: current.id }, headers);
    }

    if (parts.length === 2 && parts[1] === "results" && req.method === "GET") {
      return json(200, await results(e), new Headers({ "Cache-Control": "no-store" }));
    }

    return json(405, { error: "Not a route of the A/B test." });
  };
}

/** One line on where the test stands. */
export function summarize(arms: ArmResult[]): string {
  const variants = arms.filter((a) => a.comparison);
  if (variants.length === 0) return "Only the still is live: there is nothing to compare yet.";
  const better = variants.filter((a) => a.comparison!.verdict === "better");
  const worse = variants.filter((a) => a.comparison!.verdict === "worse");
  const tooFew = variants.filter((a) => a.comparison!.verdict === "too-few");
  if (better.length) {
    const best = better.sort((a, b) => b.rate - a.rate)[0]!;
    return `${best.label} gets more clicks than the still (${pct(best.rate)} against ${pct(arms.find((a) => a.kind === "still")?.rate ?? 0)}).`;
  }
  if (tooFew.length === variants.length) return "Too few visitors to call a winner yet. Keep the test running.";
  if (worse.length === variants.length) return "Every variant gets fewer clicks than the still.";
  const parts = [`No variant beats the still yet.`];
  if (worse.length) parts.push(`${worse.map((a) => a.label).join(", ")} ${worse.length === 1 ? "does" : "do"} worse.`);
  if (tooFew.length) parts.push(`${tooFew.length} still ${tooFew.length === 1 ? "has" : "have"} too few visitors.`);
  return parts.join(" ");
}

function pct(r: number) {
  return `${(r * 100).toFixed(1)}%`;
}

function json(status: number, body: unknown, headers = new Headers()): Response {
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name: string, value: string, maxAge: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax; HttpOnly`;
}
