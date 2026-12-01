# mischief-motion-ab

Does motion on a product photo get more clicks than the still? Make a few looping motion variants of one product photo with [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) on OpenRouter, show each visitor one of them or the plain still, and see which one people click. Three variants of one product cost 4.5 cents.

| The still (control) | Slow push in |
| --- | --- |
| ![The sample product still](docs/still.jpg) | ![The same still with a slow push in, looped](docs/push-in.gif) |

## Copy for AI

```text
Build a motion A/B tester for product pages in this project using tbc/mischief-1 on OpenRouter.
Use https://github.com/ZakKrevitt/mischief-motion-ab as the reference implementation, especially
src/mischief.ts (copy it in as-is), src/app/clips.ts (the paid-job ledger), src/app/canvas.ts
(16:9 framing), src/ab/handler.ts, src/ab/stats.ts and AGENTS.md.
Step 1, generate: place the product photo whole on a 16:9 frame (pad with its border colour or a
blurred copy, because mischief center-crops anything else). That frame is the control arm and
the first frame of every clip, so the arms differ only in motion. Make 3 or 4 motion variants
from short prompts (slow push in, turntable, light sweep), 3 s at 480p, and loop each with
ffmpeg (ping-pong, or a 0.5 s crossfade of the end into the start; mischief has no last_frame).
Run at most 3 clips at once, stop the batch when createBatchGuard says so, write each job id to
a ledger the moment the submit is accepted, and key clips by a hash of their inputs so a rerun
resumes or reuses instead of paying again.
Step 2, serve: one fetch handler (Request in, Response out) that runs on the edge or in Node.
Assign each visitor an arm at random with a sticky cookie, the still included. Count each
visitor once, and each visitor who clicks once, so every visitor is one independent trial.
Do not count prefetches. Store counts where increments are atomic (SQL, Durable Objects,
Redis), not a read-modify-write key-value store.
Results: click rate per arm, and a two-proportion z-test (pooled, two-sided) of each variant
against the still, with alpha split across the variants (Bonferroni). Say "too few" instead
of a p-value below 100 visitors or 5 clicks per arm. Show each arm's file size.
mischief limits: image to video only, every clip needs a start image AND a prompt. 16:9 only,
3 or 5 s, 480p (832x480) or 720p (1280x720), 16 fps, no audio, seed not repeatable.
The API is async: POST /api/v1/videos, poll the polling_url until completed, then download
/api/v1/videos/{id}/content?index=0 within 24 hours, and serve your own copy (never the
signed OpenRouter URL). Read the key from OPENROUTER_API_KEY in .env, on your machine only.
Show the cost and wall time of every clip and the total. Never retry a submit automatically.
```

## Quickstart

Needs Node 20.12 or newer and ffmpeg (for the loops).

```bash
git clone https://github.com/ZakKrevitt/mischief-motion-ab && cd mischief-motion-ab
npm install
cp .env.example .env                                   # then paste your key from openrouter.ai/settings/keys
npm run test-run -- path/to/product.jpg --dry-run       # free: writes the 16:9 still and prints the price
npm run test-run -- path/to/product.jpg                 # 3 variants, 3 s at 480p, about $0.045
npm run dev                                            # product page and results at http://localhost:5174
```

No product photo? `npm run make-still` makes the sample one, a made-up fur hot-water bottle in a candy-pink shop (about $0.14), at `samples/fur-bottle.png`.

Open the product page in a few private windows to be assigned different arms, press **Add to basket**, and watch `results.html`. To see the results page with real-looking numbers without real visitors, run `npm run simulate -- <id> --visitors 4000 --rates still=0.03,push-in=0.045 --reset` (free; it writes fake counts, so never run it on a live test).

## Step 1: the variants

```bash
npm run test-run -- product.jpg --variants push-in,turntable,light-sweep,float
npm run test-run -- product.jpg --name "Blue lamp" --loop crossfade --duration 5 --resolution 720p
npm run test-run -- product.jpg --retry-failed          # pay again only for clips that failed
```

Variants: `push-in`, `turntable`, `light-sweep`, `orbit`, `float`, `breeze`, `tilt-up`, `glint`, `dolly-left`, `settle` (prompts in `src/app/variants.ts`).

It writes `experiments/<name>/`: `frame.jpg` (the still, which is also the first frame of every clip), one looped `.mp4` per variant, the raw clips and the paid-job ledger in `clips/`, and `experiment.json` with each prompt, cost and wall time. Run the same command again and it reuses every finished clip and resumes any job that was submitted but not saved, so it never pays twice.

Loops: mischief has no last frame, so a clip ends somewhere new. `pingpong` (default) plays it forward and back; `crossfade` blends the last half second into the first and keeps the direction of the motion.

## Step 2: the test

`src/ab/handler.ts` is one function from `Request` to `Response`, with three routes:

| Route | What it does |
| --- | --- |
| `GET /ab/:id` | Picks this visitor's arm (sticky for 30 days) and returns the media URL |
| `POST /ab/:id/click` | Counts a click for this visitor's arm |
| `GET /ab/:id/results` | Visitors, clickers, click rate, and the test per arm |

The demo product page (`public/product.js`) is the snippet you would put on a real product page: fetch the arm, show the video or the still, post a click from your buy button.

How it decides: each visitor is one trial, counted once, and a clicker is a visitor who clicked at least once. Each variant is compared with the still by a two-proportion z-test, with the 5% false-win rate split across the variants. Under 100 visitors or 5 clicks per arm it says "too few" instead of a number.

How long it takes: at a 3% click rate, seeing a lift to 4.5% with 3 variants needs about 3,400 visitors per arm, so about 13,600 in all. With 10 variants it needs far more. Start with 3.

### Putting it on a real store

The local server is for trying it. For real traffic, run the handler on the edge next to your store, so the cookie is first-party, and keep the counts in storage that increments atomically. `edge/cloudflare-worker.ts` does that with Workers and D1. We have not deployed it; it is there as a starting point. Upload each `experiments/<id>/` folder to your static host or R2 and point `MEDIA_BASE` at it.

Generating clips stays on your machine. The edge never needs your OpenRouter key.

## What it costs

| Test | Cost |
| --- | --- |
| 1 product, 3 variants, 3 s at 480p | $0.045 |
| 1 product, 10 variants, 3 s at 480p | $0.15 |
| 20 products, 3 variants each | $0.90 |
| 1 product, 3 variants, 5 s at 720p | $0.15 |

Each run prints what each clip cost and how long it took, and the total.

## Watch out

- Use only product photos you own or have the right to use.
- A video weighs more than a still (the results page shows each file's size). If your page gets slower, the test measures speed as well as motion. Measure load time with and without the loop.
- A motion model can change a product's shape or label. Look at every loop before it goes live.

## Layout

```text
src/mischief.ts        the shared client (copied unchanged from mischief-template)
src/app/clips.ts       runs clips with the paid-job ledger: resume, reuse, batch guard
src/app/canvas.ts      puts a photo whole on a 16:9 frame
src/app/variants.ts    the motion prompts
src/app/loop.ts        ping-pong and crossfade loops with ffmpeg
src/app/experiment.ts  step 1: photo to experiment folder
src/app/stills.ts      the optional sample still
src/ab/handler.ts      step 2: assignment, counting, results (web standards only)
src/ab/stats.ts        the two-proportion test
src/ab/counters.ts     where counts live
src/app/server.ts      the local server
public/                the demo product page and the results page, no build step
edge/                  the handler as a Cloudflare Worker (not deployed by us)
scripts/               test-run (step 1), make-still, simulate, check-keys
test/                  offline tests: mischief is faked
AGENTS.md              API facts, prices and rules for coding agents
PROMPT.md              the Copy for AI prompt
```

`npm test` runs offline (nothing is fetched or billed). `npm run typecheck` checks types. `npm run check-keys` looks for API keys and runs before every push.

## License

MIT
