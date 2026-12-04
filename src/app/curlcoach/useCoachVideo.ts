"use client";
import { useEffect, useMemo, useState } from "react";
import {
  ClipAccessError,
  watchCoachPreview,
} from "@/lib/curlcoach/shot-flag-clip";
import {
  createPreviewBuffer,
  previewFreshMs,
} from "@/lib/curlcoach/rolling-preview";

export function useCoachVideo(gameId?: string) {
  const buffer = useMemo(() => createPreviewBuffer(), [gameId]);
  const [state, setState] = useState("Finding Studio…");
  useEffect(() => {
    if (!gameId) return;
    const game = gameId;
    let current: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    let disposed = false;
    function stop() {
      clearTimeout(timer);
      current?.abort();
      current = null;
      buffer.clear();
    }
    async function connect() {
      if (disposed || current || document.hidden) return;
      const controller = new AbortController();
      current = controller;
      let decoded = false;
      let checking = false;
      let lastFrame = performance.now();
      let hasFrame = false;
      setState("Connecting to Studio video…");
      const watchdog = setInterval(() => {
        if (performance.now() - lastFrame > (hasFrame ? previewFreshMs : 20000))
          controller.abort();
      }, 1000);
      let retry = true;
      let problem = "Recent video reconnecting…";
      try {
        await watchCoachPreview(game, controller.signal, (data) => {
          if (controller.signal.aborted || !buffer.append(data)) return;
          lastFrame = performance.now();
          hasFrame = true;
          if (decoded && buffer.fresh()) {
            delay = 2000;
            setState("Video ready");
          } else if (!checking && !decoded) {
            checking = true;
            const url = URL.createObjectURL(buffer.snapshot().at(-1)!.jpeg);
            const img = new Image();
            img.src = url;
            void img
              .decode()
              .then(
                () => {
                  if (!controller.signal.aborted) {
                    decoded = true;
                    buffer.confirmDecoded();
                  }
                },
                () => controller.abort(),
              )
              .finally(() => {
                URL.revokeObjectURL(url);
                checking = false;
              });
          }
        });
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === 1400)
          problem =
            "Refresh the game screen in Studio to enable the rolling preview.";
        if (
          !controller.signal.aborted &&
          error instanceof Error &&
          error.message.startsWith("Studio ")
        )
          problem = error.message;
        if (error instanceof ClipAccessError) {
          retry = false;
          if (current === controller) setState(error.message);
        }
      } finally {
        clearInterval(watchdog);
        if (current === controller) {
          current = null;
          controller.abort();
          if (!hasFrame || !retry) buffer.clear();
          if (retry && !disposed && !document.hidden) {
            setState(problem);
            timer = setTimeout(connect, hasFrame ? 0 : delay);
            delay = Math.min(60000, delay * 2);
          }
        }
      }
    }
    function visibility() {
      stop();
      delay = 2000;
      if (!document.hidden) void connect();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    void connect();
    return () => {
      disposed = true;
      stop();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
    };
  }, [gameId, buffer]);
  return { state, buffer };
}
