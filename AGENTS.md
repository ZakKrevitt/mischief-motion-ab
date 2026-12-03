# AGENTS.md

Notes for coding agents working in this repo or building the same thing elsewhere.

## What this repo is

Two steps. Step 1 (command line, on your machine) turns one product photo into a 16:9 still and a few looping motion variants made with tbc/mischief-1 on OpenRouter. Step 2 (a fetch handler) shows each visitor one arm, the still or a variant, counts clicks, and tests each variant against the still.

- `src/mischief.ts`: the shared client, copied unchanged from [mischief-template](https://github.com/ZakKrevitt/mischief-template). Change it there first, then copy it here.
- `src/app/clips.ts`: runs a batch of clips with a paid-job ledger, so a rerun never pays twice.
- `src/app/canvas.ts`: places a photo whole on a 16:9 frame (copied from [mischief-store](https://github.com/ZakKrevitt/mischief-store)).
- `src/app/variants.ts`, `loop.ts`, `experiment.ts`: step 1. `stills.ts`: the optional sample still.
- `src/ab/handler.ts` and `stats.ts`: step 2, using Web standards. `counters.ts` includes the Node-only `FileCounters`; edge adapters import its `Counters` type only and supply their own storage.
- `src/app/server.ts`: the local server (demo product page, results page, media). It never sees the key.
- `edge/cloudflare-worker.ts`: the handler as a Worker with D1 counts. Not deployed by us.

## The model, in short

- Every clip needs a start image (`first_frame`) and a prompt. A missing prompt is a free 400.
- Output is 16:9 only: 480p is 832x480, 720p is 1280x720, 16 fps, 3 or 5 seconds (3.06 or 5.06 s of video), no audio, no `last_frame`.
- Non-16:9 input is center-cropped by the model, which is why `canvas.ts` pads instead.
- The seed is not repeatable, so the kit does not send one, and a clip cannot be remade identically.
- 16 to 27 s per clip. Outputs can be downloaded for 24 hours; the kit saves the MP4 at once.

## Prices (OpenRouter, checked 2026-12-01; check the current ones)

| What | Price |
| --- | --- |
| mischief, 480p | $0.005 per second: $0.015 for 3 s, $0.025 for 5 s |
| mischief, 720p | $0.01 per second: $0.03 for 3 s, $0.05 for 5 s |
| google/gemini-3-pro-image still (optional sample) | about $0.14 each |

One product with 3 variants at 3 s 480p is $0.045. Ten variants is $0.15. A 20-product catalogue with 3 variants each is $0.90. Each run prints what it paid (OpenRouter's `usage.cost`, or the table estimate marked `~`) and its wall time.

## Not paying twice (clips.ts)

- Each clip is keyed by a hash of model, prompt, duration, resolution and the start-image bytes.
- `jobs.json` in the clips folder gets the job id as soon as the submit is accepted (the first `onUpdate`), before the first poll.
- On a rerun: a saved MP4 is reused, a saved job id is resumed with `resume()`, a failed clip is left alone unless `--retry-failed` is passed. A job that completed but failed to download stays resumable.
- `createBatchGuard()` stops new submits on 401, 402 or 403, after 3 server errors in a row, or after 5 submits that may have been billed. At most 3 clips at once. Submits are never retried.

## The A/B test (src/ab)

- Arms are the still plus every variant whose clip exists. A cookie `mab_<id>` holds the arm for 30 days. A cookie naming an arm that no longer exists is replaced.
- The unit is a visitor: counted once on first assignment, and once as a clicker on their first click (`mab_<id>_c`). Views and raw clicks are also kept, for interest. Repeat views by one person are not independent trials, so the test does not use them.
- Requests with `Sec-Purpose: prefetch` are not counted.
- Test: two-proportion z-test, pooled standard error, two-sided, each variant against the still, alpha 0.05 divided by the number of variants (Bonferroni). Below 100 visitors, or fewer than 5 clickers or 5 non-clickers in either arm, the verdict is "too few".
- Assignment is uniform. More variants means fewer visitors per arm and a smaller alpha each: with 10 variants a store needs far more traffic to see anything. Start with 3.
- `npm run simulate` sends fake visitors through the handler. At a 3% base rate, an 80% chance of telling 3% from 4.5% with 3 variants takes about 3,400 visitors per arm, so about 13,600 in all.

## Counting on the edge

The handler takes a `Counters` with `incr` and `getMany`. Back it with storage that increments atomically: SQL (`INSERT ... ON CONFLICT DO UPDATE SET n = n + 1`, as in the Worker), a Durable Object, or Redis `INCR`. Workers KV and similar stores read, add and write back, so concurrent visitors lose counts and the test compares wrong numbers. `FileCounters` is for the local server only (one process).

## Serving the media

Serve your own copies of the loops (the signed OpenRouter URLs expire). The local server serves `.jpg`, `.png` and `.mp4` from `experiments/` and nothing else: not `experiment.json` through `/experiments/`, not the ledger, not the counts. Videos are served with range requests, which Safari needs.

## Rules

- The key comes from `OPENROUTER_API_KEY` in `.env` and is used only by step 1 on your machine. The handler and the server never need it.
- Run `npm test` (offline: mischief is faked, and the ffmpeg test makes its own clip) and `npm run typecheck` before pushing. `npm run check-keys` runs before every push.

## What surprised us

- Comparing the loop against the original square product photo would test the crop as well as the motion. The control is the same 16:9 frame the clips start from.
- A ping-pong loop doubles the file size. A crossfade loop is shorter than the clip by the fade.
