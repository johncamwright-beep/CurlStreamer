import { z } from "zod";

const milliseconds = z.number().int().positive().max(8640000000000000);
const gap = z
  .tuple([milliseconds, milliseconds])
  .refine(([stop, resume]) => resume > stop);
export const outputIndexSchema = z.strictObject({
  videoId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/),
  gaps: z.array(gap).max(32),
  stoppedAt: milliseconds.optional(),
});
export type OutputIndex = z.infer<typeof outputIndexSchema>;
const checkpointSchema = outputIndexSchema.extend({
  at: milliseconds,
  frames: z.number().int().nonnegative(),
});
type Checkpoint = z.infer<typeof checkpointSchema>;
type Sample = { capturedAt: number; totalFrames: number; sentKbps: number };

// OBS reports output progress approximately every two seconds. Never turn a
// gap in WebView health notifications alone into a gap in the recording.
export function observeOutput(
  videoId: string,
  previous: Checkpoint | undefined,
  { capturedAt: at, totalFrames: frames, sentKbps }: Sample,
  active: boolean,
): Checkpoint | undefined {
  const last = previous?.videoId === videoId ? previous : undefined;
  if (last && at <= last.at) return last;
  if (!active || !frames || !sentKbps || frames === last?.frames) {
    if (!last || last.stoppedAt) return last;
    return { ...last, stoppedAt: last.at };
  }
  const gaps = last?.gaps.slice() ?? [];
  if (last) {
    const reset = frames < last.frames;
    // Only a confirmed counter reset permits extrapolation back to the
    // encoder restart. The native program output uses a fixed 30 fps.
    const resume = reset
      ? Math.max(last.at, at - Math.round((frames * 1000) / 30))
      : at;
    const stop = last.stoppedAt ?? (reset ? last.at : undefined);
    if (stop !== undefined && resume - stop > 4000) gaps.push([stop, resume]);
  }
  return { videoId, gaps: gaps.slice(-32), at, frames };
}

let output:
  { gameId: string; checkpoint: Checkpoint; updated: number } | undefined;
export function outputIndex(gameId: string): OutputIndex | undefined {
  if (!output || output.gameId !== gameId || Date.now() - output.updated > 8000)
    return;
  const { videoId, gaps, stoppedAt } = output.checkpoint;
  return { videoId, gaps, stoppedAt };
}
const sampleSchema = z.object({
  gameId: z.uuid(),
  nativeHealth: z.object({
    capturedAt: milliseconds,
    totalFrames: z.number().int().nonnegative(),
    sentKbps: z.number().nonnegative(),
  }),
});

// Keep only stream timing, scoped to one game and one YouTube recording.
// Do not depend on a phone being present to observe a restart.
export function trackStudioOutput(
  gameId: string,
  videoId: string,
  active: () => boolean,
) {
  const key = "curlstreamer.obs." + gameId + "." + videoId;
  let checkpoint: Checkpoint | undefined;
  try {
    const stored = checkpointSchema.safeParse(
      JSON.parse(localStorage.getItem(key) ?? "null"),
    );
    if (stored.success && stored.data.videoId === videoId)
      checkpoint = stored.data;
  } catch {
    /* Storage is optional in the embedded browser. */
  }
  function sample(event: Event) {
    const parsed = sampleSchema.safeParse((event as CustomEvent).detail);
    if (!parsed.success || parsed.data.gameId !== gameId) return;
    const native = parsed.data.nativeHealth;
    if (Math.abs(native.capturedAt - Date.now()) > 8000) return;
    const next = observeOutput(videoId, checkpoint, native, active());
    if (!next) return;
    output = { gameId, checkpoint: next, updated: native.capturedAt };
    if (next === checkpoint) return;
    checkpoint = next;
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Keep the in-memory index. */
    }
  }
  window.addEventListener("studio-local-health", sample);
  return () => {
    window.removeEventListener("studio-local-health", sample);
    if (output?.gameId === gameId && output.checkpoint.videoId === videoId)
      output = undefined;
  };
}
