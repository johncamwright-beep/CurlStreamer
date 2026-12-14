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
    // Each peer has its own short-lived grant. Warm its replacement before
    // expiry and retire the previous peer only after a new picture decodes.
    let active: AbortController | undefined;
    let opening: AbortController | undefined;
    let retryAt = 0;
    let delay = 1000;
    let renewAt = Infinity;
    let disposed = false;
    let accessDenied = false;

    function stop() {
      active?.abort();
      opening?.abort();
      active = opening = undefined;
    }
    async function connect() {
      if (disposed || opening || document.hidden || accessDenied) return;
      const controller = new AbortController();
      const { signal } = controller;
      opening = controller;
      const started = performance.now();
      const timeout = setTimeout(() => controller.abort(), 16000);
      let checking = false;
      let failures = 0;
      let problem = "Recent video reconnecting…";
      if (!buffer.fresh()) setState("Connecting to Studio video…");
      try {
        await watchCoachPreview(game, signal, async (data, output) => {
          if (
            signal.aborted ||
            checking ||
            data.byteLength < 12 ||
            data.byteLength > 48 * 1024 + 8
          )
            return;
          checking = true;
          const url = URL.createObjectURL(
            new Blob([data.slice(8)], { type: "image/jpeg" }),
          );
          try {
            const image = new Image();
            image.src = url;
            await image.decode();
            if (signal.aborted) return;
            // During overlap either connection may receive a given frame first.
            // Promote even an identical picture, but never append it twice.
            const appended = buffer.append(data, output);
            if (
              !appended &&
              (opening !== controller ||
                new DataView(data).getFloat64(0) !==
                  buffer.snapshot().at(-1)?.at)
            )
              return;
            failures = 0;
            buffer.confirmDecoded();
            if (opening === controller) {
              clearTimeout(timeout);
              active?.abort();
              active = controller;
              opening = undefined;
              delay = 1000;
              renewAt = started + 95000;
              retryAt = 0;
            }
          } catch {
            if (++failures >= 3) controller.abort();
          } finally {
            checking = false;
            URL.revokeObjectURL(url);
          }
        });
      } catch (error) {
        if (!signal.aborted && error instanceof ClipAccessError) {
          accessDenied = true;
          stop();
          buffer.clear(error);
          setState(error.message);
        } else if (
          !signal.aborted &&
          error instanceof Error &&
          error.message.startsWith("Studio ")
        ) {
          problem = error.message;
        }
      } finally {
        clearTimeout(timeout);
        controller.abort();
        if (active === controller) {
          active = undefined;
          if (!opening) void connect();
        } else if (opening === controller) {
          opening = undefined;
          retryAt = performance.now() + delay;
          delay = Math.min(10000, delay * 2);
          if (!buffer.fresh()) setState(problem);
        }
      }
    }
    function check() {
      const now = performance.now();
      if (
        now >= retryAt &&
        (!active || now >= renewAt || buffer.ageMs() >= 2000)
      )
        void connect();
    }
    function visibility() {
      if (document.hidden) {
        stop();
        setState("Recent video paused");
        return;
      }
      if (accessDenied) buffer.clear();
      accessDenied = false;
      retryAt = 0;
      delay = 1000;
      check();
    }
    const watchdog = setInterval(check, 500);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("online", visibility);
    window.addEventListener("pageshow", visibility);
    reconnect.current = check;
    restart.current = () => {
      opening?.abort();
      opening = undefined;
      visibility();
      void connect();
    };
    check();
    return () => {
      disposed = true;
      restart.current = reconnect.current = null;
      clearInterval(watchdog);
      stop();
      buffer.clear();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("online", visibility);
      window.removeEventListener("pageshow", visibility);
    };
  }, [gameId, buffer]);
  return {
    state: ready ? "Video ready" : state,
    buffer,
    ready,
    restart: () => restart.current?.(),
  };
}
