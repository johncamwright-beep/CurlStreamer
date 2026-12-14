"use client";

import { useEffect, useRef, useState } from "react";
import {
  captureCoachReplay,
  sendCoachReplay,
} from "@/lib/curlcoach/shot-flag-clip";
import RecentVideoPicker from "./RecentVideoPicker";
import type { PreviewBuffer } from "@/lib/curlcoach/rolling-preview";

export default function CoachReplay({
  gameId,
  active,
  buffer,
}: {
  gameId: string;
  active: boolean;
  buffer: PreviewBuffer;
}) {
  const pending = useRef<AbortController | null>(null);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => () => pending.current?.abort(), []);
  async function send(clipId: string, start: number, end: number) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSending(true);
    setMessage("Sending replay…");
    try {
      await sendCoachReplay(
        gameId,
        clipId,
        Math.round(start * 1000),
        controller.signal,
        Math.round(end * 1000),
      );
      if (!controller.signal.aborted) setMessage("Replay sent to stream.");
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          error instanceof Error && error.name === "Error"
            ? error.message
            : "Studio didn’t confirm playback. Check the stream before loading another replay.",
        );
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSending(false);
    }
  }
  return (
    <section className="shot-flag-entry" aria-label="Stream replay">
      <fieldset disabled={sending}>
        <RecentVideoPicker
          gameId={gameId}
          buffer={buffer}
          autoOpen={active}
          replay
          loadClip={captureCoachReplay}
          title="Load video"
          doneLabel="Send to stream"
          positionLabel="Replay start"
          onChoose={(clip, start, _duration, end) => {
            if (clip.replayId && end !== undefined)
              void send(clip.replayId, start, end);
          }}
        />
      </fieldset>
      {message && <p role="status">{message}</p>}
    </section>
  );
}
