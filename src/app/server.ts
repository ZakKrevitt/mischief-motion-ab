/**
 * The local server: runs the A/B handler on Node, serves the demo product page and the results
 * page from public/, and the experiment media from experiments/.
 *
 *   /                          a demo product page that shows this visitor's arm
 *   /results.html?id=<id>      click rates and the test
 *   /ab/...                    the A/B handler (src/ab/handler.ts)
 *   /experiments/<id>/<file>   frames and loops
 *
 * It never sees your OpenRouter key: generating clips is step 1, on the command line.
 * Counts are kept in experiments/<id>/counts.json.
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { createAbHandler } from "../ab/handler.ts";
import { FileCounters, type Counters } from "../ab/counters.ts";
import { readExperiment, type Experiment } from "./experiment.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".mp4": "video/mp4",
};

export interface ServerOptions {
  root?: string;
  publicDir?: string;
  /** Injected in tests. */
  counters?: Counters;
  random?: () => number;
}

export function createApp(opts: ServerOptions = {}) {
  const root = resolve(opts.root ?? "experiments");
  const publicDir = resolve(opts.publicDir ?? "public");
  const counters = opts.counters ?? new FileCounters(join(root, "counts.json"));

  const getExperiment = async (id: string): Promise<Experiment | null> => {
    const dir = safeJoin(root, id);
    if (!dir || !existsSync(join(dir, "experiment.json"))) return null;
    return readExperiment(dir);
  };
  const listExperiments = async (): Promise<Experiment[]> => {
    if (!existsSync(root)) return [];
    const out: Experiment[] = [];
    for (const d of await readdir(root, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const e = await getExperiment(d.name).catch(() => null);
      if (e) out.push(e);
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  };

  const ab = createAbHandler({ getExperiment, listExperiments, counters, mediaBase: "/experiments/", random: opts.random });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const request = await toRequest(req, url);
    const answer = await ab(request);
    if (answer) return sendResponse(res, answer);

    if (req.method !== "GET" && req.method !== "HEAD") return sendResponse(res, Response.json({ error: "Method not allowed." }, { status: 405 }));
    if (url.pathname.startsWith("/experiments/")) {
      const parts = url.pathname.slice("/experiments/".length).split("/").map(decodeURIComponent);
      // Serve media only, never the counts or the paid-job ledger.
      if (![".jpg", ".png", ".mp4"].includes(extname(parts.at(-1) ?? ""))) return notFound(res);
      return sendFile(req, res, safeJoin(root, ...parts));
    }
    const path = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    return sendFile(req, res, safeJoin(publicDir, ...path.split("/").map(decodeURIComponent)));
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) sendResponse(res, Response.json({ error: (err as Error).message }, { status: 500 }));
      else res.end();
    });
  });
  return { server };
}

async function toRequest(req: IncomingMessage, url: URL): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) headers.set(k, v.join(", "));
  }
  let body: string | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64_000) throw new Error("Request body too large.");
      chunks.push(chunk as Buffer);
    }
    body = Buffer.concat(chunks).toString("utf8");
  }
  return new Request(url, { method: req.method, headers, body });
}

async function sendResponse(res: ServerResponse, answer: Response) {
  const headers: Record<string, string | string[]> = {};
  answer.headers.forEach((v, k) => {
    if (k !== "set-cookie") headers[k] = v;
  });
  const cookies = answer.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(answer.status, headers);
  res.end(Buffer.from(await answer.arrayBuffer()));
}

function notFound(res: ServerResponse) {
  return sendResponse(res, Response.json({ error: "Not found." }, { status: 404 }));
}

function safeJoin(root: string, ...parts: string[]): string | null {
  const full = normalize(join(root, ...parts));
  return full === root || full.startsWith(root + sep) ? full : null;
}

async function sendFile(req: IncomingMessage, res: ServerResponse, file: string | null) {
  if (!file || !existsSync(file) || !(await stat(file)).isFile()) return notFound(res);
  const size = (await stat(file)).size;
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  // Safari will not play an mp4 without range requests.
  const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-cache" });
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}
