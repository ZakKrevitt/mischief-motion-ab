/**
 * Where the A/B counts live. The handler only needs to add one to a counter and read some back.
 *
 *   MemoryCounters   for tests
 *   FileCounters     one JSON file, for the local server (one process)
 *
 * On the edge, back this with storage that increments atomically: a SQL row
 * (`UPDATE ... SET n = n + 1`), a Durable Object, or Redis INCR. Plain key-value stores such as
 * Workers KV or Vercel Edge Config read, add and write back, so two visitors at once can lose a
 * count, and the test then compares wrong numbers. See edge/cloudflare-worker.ts.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface Counters {
  incr(key: string): Promise<void>;
  getMany(keys: string[]): Promise<Record<string, number>>;
}

export class MemoryCounters implements Counters {
  readonly data = new Map<string, number>();
  async incr(key: string) {
    this.data.set(key, (this.data.get(key) ?? 0) + 1);
  }
  async getMany(keys: string[]) {
    return Object.fromEntries(keys.map((k) => [k, this.data.get(k) ?? 0]));
  }
}

/** Keeps every count in memory and writes the file after each change, one write at a time. */
export class FileCounters implements Counters {
  private data: Record<string, number> | null = null;
  private loading: Promise<Record<string, number>> | null = null;
  private writing: Promise<void> = Promise.resolve();
  constructor(readonly file: string) {}

  private async load(): Promise<Record<string, number>> {
    if (this.data) return this.data;
    this.loading ??= (async () => {
      this.data = existsSync(this.file) ? (JSON.parse(await readFile(this.file, "utf8")) as Record<string, number>) : {};
      return this.data;
    })().catch((err) => { this.loading = null; throw err; });
    return this.loading;
  }

  async incr(key: string) {
    const data = await this.load();
    data[key] = (data[key] ?? 0) + 1;
    const snapshot = JSON.stringify(data, null, 2) + "\n";
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true });
      await writeFile(`${this.file}.tmp`, snapshot);
      await rename(`${this.file}.tmp`, this.file);
    });
    await this.writing;
  }

  async getMany(keys: string[]) {
    const data = await this.load();
    return Object.fromEntries(keys.map((k) => [k, data[k] ?? 0]));
  }
}
