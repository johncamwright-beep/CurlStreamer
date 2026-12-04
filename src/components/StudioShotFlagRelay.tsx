"use client";

import { useEffect, type RefObject } from "react";
import { useStudioSession } from "./StudioSessionContext";

export function useStudioShotFlagRelay(
  gameId: string,
  localReplayOpen: RefObject<boolean>,
) {
  const session = useStudioSession();
  const available =
    session?.active && session.gameId === gameId && session.canCaptureCoachClip;

  useEffect(() => {
    if (!available) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function connect() {
      try {
        const { serveShotFlagClips } =
          await import("@/lib/curlcoach/shot-flag-clip");
        await serveShotFlagClips(
          gameId,
          controller.signal,
          () => localReplayOpen.current,
        );
      } catch {
        // Shot Tracker reports unavailable video when a capture is requested.
      }
      if (!controller.signal.aborted) timer = setTimeout(connect, 15_000);
    }
    void connect();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [available, gameId, localReplayOpen]);
}
