"use client";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ClipAccessError,
  watchCoachPreview,
} from "@/lib/curlcoach/shot-flag-clip";
import {
  createPreviewBuffer,
  previewFreshMs,
} from "@/lib/curlcoach/rolling-preview";

export function useCoachVideo(gameId?: string) {
  const restart = useRef<(() => void) | null>(null);
  const reconnect = useRef<(() => void) | null>(null);
  const buffer = useMemo(
    () =>
      createPreviewBuffer((force) =>
        force ? restart.current?.() : reconnect.current?.(),
      ),
    [gameId],
  );
  const ready = useSyncExternalStore(
    buffer.subscribe,
    buffer.fresh,
    () => false,
  );
  const [state, setState] = useState("Finding Studio…");
  useEffect(() => {
    if (!gameId) return;
    const game = gameId;
    let current: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2000;
    let disposed = false;
    let accessDenied = false;
    function stop() {
      clearTimeout(timer);
      current?.abort();
      current = null;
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
          if (!checking && (!decoded || !buffer.playable())) {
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
                    delay = 2000;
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
          if (current === controller) {
            accessDenied = true;
            buffer.clear(error);
            setState(error.message);
          }
        }
      } finally {
        clearInterval(watchdog);
        if (current === controller) {
          current = null;
          controller.abort();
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
      if (accessDenied) buffer.clear();
      accessDenied = false;
      delay = 2000;
      if (document.hidden) setState("Recent video paused");
      else void connect();
    }
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    reconnect.current = () => {
      if (disposed || current || document.hidden || accessDenied) return;
      clearTimeout(timer);
      delay = 2000;
      void connect();
    };
    restart.current = visibility;
    void connect();
    return () => {
      restart.current = null;
      disposed = true;
      reconnect.current = null;
      stop();
      buffer.clear();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
    };
  }, [gameId, buffer]);
  return {
    state: ready ? "Video ready" : state,
    buffer,
    ready,
    restart: () => restart.current?.(),
  };
}
