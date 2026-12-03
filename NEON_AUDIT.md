# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 77 | 5 | 8 | 40 | resume(jobId) throws without attaching a job object when the initial GET fails, causing runClips to mark a submitted paid job as failed in jobs.json |
| 78 | 3 | 5 | 15 | AGENTS.md states src/ab/counters.ts uses Web standards only and runs in Workers or Vercel Edge, but it imports Node built-in modules |
| 79 | 5 | 5 | 25 | FileCounters.load() has a race condition on concurrent cold-start increments that can lose counts |

Verification: 66 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
