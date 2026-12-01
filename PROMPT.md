# Copy for AI

Paste this into your coding agent.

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
