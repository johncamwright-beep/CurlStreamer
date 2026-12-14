"use client";

import { useEffect, useRef, type RefObject } from "react";
import { useStudioSession } from "./StudioSessionContext";

export function useStudioShotFlagRelay(
  gameId: string,
  localReplayOpen: RefObject<boolean>,
) {
  const session = useStudioSession();
  const addresses = useRef<readonly string[]>([]);
  addresses.current = session?.coachReview?.addresses ?? [];
  const available =
    session?.active && session.gameId === gameId && session.canCaptureCoachClip;

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    async function connect() {
      const started = performance.now();
      try {
        const { serveShotFlagClips } =
          await import("@/lib/curlcoach/shot-flag-clip");
        await serveShotFlagClips(
          gameId,
          controller.signal,
          () => localReplayOpen.current,
          () => addresses.current,
        );
      } catch {
        // Shot Tracker reports unavailable video when a capture is requested.
      }
      if (performance.now() - started > 30000) delay = 1000;
      if (!controller.signal.aborted) timer = setTimeout(connect, delay);
      delay = Math.min(15000, delay * 2);
    }
    void connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [available, gameId, localReplayOpen]);
}
