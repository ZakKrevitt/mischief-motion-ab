/**
 * Makes a mischief clip loop without a jump, with ffmpeg. mischief has no last_frame, so a clip
 * ends somewhere other than where it started. Two ways round it:
 *
 *   pingpong   play forward, then backward (6 s from a 3 s clip). Works for any motion,
 *              but a push in becomes a push in and out.
 *   crossfade  fade the last 0.5 s into the first 0.5 s (2.5 s from a 3 s clip). Keeps the
 *              direction of the motion; a big move shows a soft blend at the seam.
 *
 * Output is H.264 MP4, yuv420p, no audio, with the index at the front so it starts at once.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

export type LoopMode = "pingpong" | "crossfade" | "none";
export const LOOP_MODES: LoopMode[] = ["pingpong", "crossfade", "none"];
export const CROSSFADE_S = 0.5;

/** ffmpeg arguments for a loop. `clipSeconds` is the clip's real length (mischief gives 3.06 or 5.06 s). */
export function loopArgs(input: string, output: string, mode: Exclude<LoopMode, "none">, clipSeconds: number, fade = CROSSFADE_S): string[] {
  let filter: string;
  if (mode === "pingpong") {
    // Drop the first frame of the reversed half, so the turn does not hold a frame twice.
    filter = "[0:v]split[f][b];[b]reverse,trim=start_frame=1,setpts=PTS-STARTPTS[r];[f][r]concat=n=2:v=1:a=0,format=yuv420p[out]";
  } else {
    if (!(clipSeconds > fade * 2)) throw new Error(`A ${clipSeconds} s clip is too short for a ${fade} s crossfade.`);
    const body = clipSeconds - fade;
    const offset = (body - fade).toFixed(3);
    // body = the clip after its first `fade` seconds; its end fades into the clip's own start.
    filter =
      `[0:v]split[a][b];[a]trim=start=${fade},setpts=PTS-STARTPTS[body];` +
      `[b]trim=end=${fade},setpts=PTS-STARTPTS[head];` +
      `[body][head]xfade=transition=fade:duration=${fade}:offset=${offset},format=yuv420p[out]`;
  }
  return ["-loglevel", "error", "-y", "-i", input, "-filter_complex", filter, "-map", "[out]", "-an", "-c:v", "libx264", "-crf", "23", "-preset", "medium", "-movflags", "+faststart", output];
}

/** Length of a video in seconds, with ffprobe. */
export async function videoSeconds(file: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  const s = Number(stdout.trim());
  if (!Number.isFinite(s) || s <= 0) throw new Error(`Could not read the length of ${file}.`);
  return s;
}

export async function hasFfmpeg(): Promise<boolean> {
  try {
    await run("ffmpeg", ["-version"]);
    await run("ffprobe", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

export async function makeLoop(input: string, output: string, mode: Exclude<LoopMode, "none">): Promise<void> {
  const seconds = await videoSeconds(input);
  await run("ffmpeg", loopArgs(input, output, mode, seconds));
}
