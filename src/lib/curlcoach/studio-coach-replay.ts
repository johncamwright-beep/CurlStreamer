import { z } from "zod";
import {
  studioSessionBridge,
  studioSessionSchema,
  type StudioSession,
} from "@/lib/studio-session";

export const maxReplayBytes = 80 * 1024 * 1024;
export const replaySelection = z
  .object({
    clipId: z.uuid(),
    startMs: z.number().int().min(0).max(90000),
    endMs: z.number().int().positive().max(90000).optional(),
  })
  .strict();

function replayCommand(
  gameId: string,
  selection: z.infer<typeof replaySelection> | null,
  signal: AbortSignal,
) {
  const bridge = studioSessionBridge();
  if (!bridge) throw Error("Studio unavailable");
  const nonce = crypto.randomUUID();
  return new Promise<void>((resolve, reject) => {
    function cleanup() {
      window.removeEventListener("studio-replay-result", receive);
      signal.removeEventListener("abort", cancel);
    }
    function cancel() {
      cleanup();
      reject(Error("Replay command interrupted"));
    }
    function receive(event: Event) {
      const receipt = (event as CustomEvent).detail;
      if (receipt?.gameId !== gameId || receipt?.nonce !== nonce) return;
      cleanup();
      if (receipt.ok === true) resolve();
      else reject(Error("Studio could not complete replay"));
    }
    signal.throwIfAborted();
    window.addEventListener("studio-replay-result", receive);
    signal.addEventListener("abort", cancel, { once: true });
    try {
      bridge!.postMessage({
        type: "studio-replay",
        gameId,
        nonce,
        action: selection ? "play" : "capture",
        ...selection,
      });
    } catch {
      cancel();
    }
  });
}

/** Bind a phone selection to the exact native snapshot, coach and continuous live output. */
export function studioCoachReplay(
  gameId: string,
  lifetime: AbortSignal,
  localReplayOpen: () => boolean,
) {
  let session: StudioSession | null = null;
  let liveGeneration = 0;
  let prepared: { id: string; actor: string; expires: number } | null = null;
  const live = () =>
    session?.active &&
    session.gameId === gameId &&
    session.outputActive &&
    session.live &&
    session.presentation === "live" &&
    session.streaming === "armed";
  const update = (event: Event) => {
    const parsed = studioSessionSchema.safeParse((event as CustomEvent).detail);
    session = parsed.success ? parsed.data : null;
    if (!live()) {
      liveGeneration++;
      prepared = null;
    }
  };
  window.addEventListener("studio-session-status", update, {
    signal: lifetime,
  });
  studioSessionBridge()?.postMessage({ type: "studio-session-observe" });
  let capturing = false;
  async function prepare(actor: string, signal: AbortSignal) {
    const generation = liveGeneration;
    const previous = session?.replay?.clipId;
    if (
      capturing ||
      !live() ||
      localReplayOpen() ||
      session?.busy ||
      !session?.replay ||
      ![1, 3].includes(session.replay.state)
    )
      throw Error("Replay unavailable");
    prepared = null;
    capturing = true;
    try {
      const capturedAt = new Date().toISOString();
      const deadline = AbortSignal.any([
        lifetime,
        signal,
        AbortSignal.timeout(22000),
      ]);
      await replayCommand(gameId, null, deadline);
      // Capture is acknowledged before OBS has finished writing the snapshot.
      const replay = await new Promise<NonNullable<StudioSession["replay"]>>(
        (resolve, reject) => {
          const cleanup = () => {
            window.removeEventListener("studio-session-status", check);
            deadline.removeEventListener("abort", cancel);
          };
          const cancel = () => {
            cleanup();
            reject(Error("Replay unavailable"));
          };
          const check = () => {
            const current = session?.replay;
            if (
              deadline.aborted ||
              !live() ||
              localReplayOpen() ||
              generation !== liveGeneration ||
              current?.state === 7
            )
              return cancel();
            if (
              current?.state === 3 &&
              current.clipId &&
              current.clipId !== previous
            ) {
              cleanup();
              resolve(current);
            }
          };
          window.addEventListener("studio-session-status", check);
          deadline.addEventListener("abort", cancel, { once: true });
          check();
        },
      );
      const clipId = replay.clipId!;
      prepared = { id: clipId, actor, expires: Date.now() + 120000 };
      return {
        replayId: clipId,
        capturedAt,
        duration: replay.durationMs / 1000,
        minimum: Math.max(0, replay.durationMs - 60000) / 1000,
      };
    } finally {
      capturing = false;
    }
  }
  return {
    prepare,
    async capture(actor: string, signal: AbortSignal) {
      const timing = await prepare(actor, signal);
      const clipId = timing.replayId;
      const deadline = AbortSignal.any([
        lifetime,
        signal,
        AbortSignal.timeout(22000),
      ]);
      const response = await fetch(`/__studio-replay/${gameId}/${clipId}`, {
        mode: "same-origin",
        cache: "no-store",
        signal: deadline,
      });
      const size = Number(response.headers.get("content-length"));
      if (
        !response.ok ||
        response.headers.get("content-type") !== "video/mp4" ||
        !Number.isSafeInteger(size) ||
        size <= 0 ||
        size > maxReplayBytes
      )
        throw Error("Replay unavailable");
      const bytes = await response.arrayBuffer();
      if (
        bytes.byteLength !== size ||
        !live() ||
        localReplayOpen() ||
        prepared?.id !== clipId ||
        session?.replay?.clipId !== clipId
      )
        throw Error("Replay changed");
      return {
        bytes,
        timing,
      };
    },
    async play(actor: string, selection: z.infer<typeof replaySelection>) {
      const replay = session?.replay;
      if (
        !live() ||
        localReplayOpen() ||
        session?.busy ||
        !prepared ||
        prepared.actor !== actor ||
        prepared.id !== selection.clipId ||
        prepared.expires <= Date.now() ||
        replay?.state !== 3 ||
        replay.clipId !== selection.clipId ||
        selection.startMs < Math.max(0, replay.durationMs - 60000) ||
        selection.startMs > replay.durationMs - 250 ||
        (selection.endMs !== undefined &&
          (selection.endMs <= selection.startMs ||
            selection.endMs > replay.durationMs))
      )
        return false;
      // Consume before crossing the native bridge, including on a lost receipt.
      prepared = null;
      await replayCommand(
        gameId,
        selection,
        AbortSignal.any([lifetime, AbortSignal.timeout(8000)]),
      );
      return true;
    },
  };
}
