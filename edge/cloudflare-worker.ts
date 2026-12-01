/**
 * The same A/B handler as a Cloudflare Worker, with counts in D1 (SQL, so increments are atomic).
 * Not deployed by the kit authors: it typechecks against the minimal types below, and the handler
 * it wraps is the one the tests cover. Check Cloudflare's current docs before you deploy.
 *
 * Setup, once:
 *   1. Put each experiments/<id>/ folder (experiment.json, frame.jpg, the loops) on static hosting
 *      or R2, and set MEDIA_BASE to its URL, ending in "/".
 *   2. Create a D1 database, bind it as DB, and run:
 *        CREATE TABLE counts (k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0);
 *   3. Route /ab/* on your store's domain to this Worker, so the cookie is first-party.
 *
 * Generating clips stays on your machine (step 1). The Worker never holds an OpenRouter key.
 */

import { createAbHandler } from "../src/ab/handler.ts";
import type { Counters } from "../src/ab/counters.ts";
import type { Experiment } from "../src/app/experiment.ts";

interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<unknown>;
  all<T>(): Promise<{ results: T[] }>;
}
interface D1Database {
  prepare(sql: string): D1Statement;
}
interface Env {
  DB: D1Database;
  MEDIA_BASE: string;
}

function d1Counters(db: D1Database): Counters {
  return {
    async incr(key) {
      await db.prepare("INSERT INTO counts (k, n) VALUES (?, 1) ON CONFLICT(k) DO UPDATE SET n = n + 1").bind(key).run();
    },
    async getMany(keys) {
      if (keys.length === 0) return {};
      const rows = await db.prepare(`SELECT k, n FROM counts WHERE k IN (${keys.map(() => "?").join(",")})`).bind(...keys).all<{ k: string; n: number }>();
      return Object.fromEntries(keys.map((k) => [k, rows.results.find((r) => r.k === k)?.n ?? 0]));
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const handler = createAbHandler({
      counters: d1Counters(env.DB),
      mediaBase: env.MEDIA_BASE,
      getExperiment: async (id) => {
        const res = await fetch(`${env.MEDIA_BASE}${id}/experiment.json`);
        return res.ok ? ((await res.json()) as Experiment) : null;
      },
    });
    return (await handler(request)) ?? new Response("Not found", { status: 404 });
  },
};
