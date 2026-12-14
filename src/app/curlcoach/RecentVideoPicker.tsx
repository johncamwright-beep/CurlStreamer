"use client";

import { useEffect, useRef, useState } from "react";
import type { captureShotFlagClip } from "@/lib/curlcoach/shot-flag-clip";
import {
  ClipAccessError,
  prepareCoachReplay,
} from "@/lib/curlcoach/shot-flag-clip";
import type {
  PreviewBuffer,
  PreviewFrame,
} from "@/lib/curlcoach/rolling-preview";
import ReplayTimeline, { type ReplayRange } from "./ReplayTimeline";
import { BufferedPicture } from "./BufferedScrubber";
import EntryOverlay from "./EntryOverlay";

type Clip = Awaited<ReturnType<typeof captureShotFlagClip>> & { url: string };
type SeekWindow = { first: number; last: number; duration: number };
type FirstFrame = {
  url: string;
  window?: SeekWindow;
  seekStarted: boolean;
  preferFirst?: boolean;
  fallback?: number;
};
const captureTimeoutMs = 75_000;
const firstSeekTimeoutMs = 1_500;
const videoError = "Video could not play. Try loading recent video again.";

export default function RecentVideoPicker({
  gameId,
  loadClip,
  title,
  doneLabel,
  positionLabel,
  preload = false,
  autoOpen = false,
  buffer,
  replay = false,
  onChoose,
}: {
  gameId: string;
  loadClip: typeof captureShotFlagClip;
  title: string;
  doneLabel: string;
  positionLabel?: string;
  preload?: boolean;
  autoOpen?: boolean;
  buffer?: PreviewBuffer;
  replay?: boolean;
  onChoose: (
    clip: Pick<Clip, "capturedAt" | "replayId" | "output">,
    time: number,
    duration: number,
    endTime?: number,
  ) => void;
}) {
  const dirty = useRef(false);
  const endTouched = useRef(false);
  const [waitingForBuffer, setWaitingForBuffer] = useState(false);
  const [frozen, setFrozen] = useState<{
    frames: PreviewFrame[];
    clipOffset: number;
    capturedAt: string;
    duration: number;
    replayId?: string;
    first: number;
    last: number;
    age: number;
  } | null>(null);
  const [trim, setTrim] = useState<ReplayRange>({ start: 0, end: 0 });
  const [previewTime, setPreviewTime] = useState(0);
  const [decodedAt, setDecodedAt] = useState<number | null>(null);
  const [stage, setStage] = useState("");
  const snapshotNumber = useRef(0);
  const [clip, setClip] = useState<Clip | null>(null);
  const [time, setTime] = useState(0);
  const [seekWindow, setSeekWindow] = useState<SeekWindow | null>(null);
  const [settled, setSettled] = useState(false);
  const [loading, setLoading] = useState<"loading" | "retrying" | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [startingVideo, setStartingVideo] = useState(false);
  const [tapToLoad, setTapToLoad] = useState(false);
  const [clipError, setClipError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const clipUrl = useRef<string | null>(null);
  const selectedClipUrl = useRef<string | null>(null);
  const pendingSeek = useRef<number | null>(null);
  const firstFrame = useRef<FirstFrame | null>(null);
  const captureRequest = useRef<AbortController | null>(null);
  const chosen = useRef<number | null>(null);

  const bounds = frozen ?? seekWindow;
  const origin = frozen
    ? Date.parse(frozen.capturedAt) -
      (frozen.duration - frozen.clipOffset) * 1000
    : 0;
  const frozenFrame =
    frozen &&
    (frozen.frames.findLast(
      (frame) => frame.at <= origin + previewTime * 1000 + 0.01,
    ) ??
      frozen.frames[0]);
  const snapshot = frozen ?? clip;
  const ready =
    !!bounds &&
    !loading &&
    !clipError &&
    (frozen ? decodedAt === frozenFrame?.at : !startingVideo && settled) &&
    (!replay || (!!snapshot?.replayId && trim.end - trim.start >= 0.24999));
  useEffect(
    () => () => {
      captureRequest.current?.abort();

      window.clearTimeout(firstFrame.current?.fallback);
      if (clipUrl.current) URL.revokeObjectURL(clipUrl.current);
    },
    [],
  );

  useEffect(() => {
    const element = video.current;
    if (
      !pickerOpen ||
      !element ||
      !clip ||
      firstFrame.current?.url !== clip.url
    )
      return;
    // Safari may defer a paused video's preload. Muted inline playback asks it
    // to decode, and the first decoded frame is paused before the initial seek.
    const showTap = () => {
      if (firstFrame.current?.url === clip.url) setTapToLoad(true);
    };
    const timer = window.setTimeout(showTap, 1_000);
    void element.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError")
        showTap();
    });
    return () => window.clearTimeout(timer);
  }, [clip, pickerOpen]);

  function flushSeek() {
    const element = video.current;
    if (!element || element.src !== clipUrl.current || element.seeking) return;
    const ready = element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
    const initial = firstFrame.current;
    if (initial) {
      if (!pickerOpen || !ready || !initial.window) return;
      element.pause();
      if (!initial.seekStarted) {
        initial.seekStarted = true;
        const target = initial.preferFirst
          ? initial.window.first
          : initial.window.last;
        if (Math.abs(element.currentTime - target) > 0.001) {
          element.currentTime = target;
          if (!initial.preferFirst)
            initial.fallback = window.setTimeout(() => {
              if (firstFrame.current !== initial || !initial.window) return;
              // Keep the downloaded clip if the near-end seek stalls.
              element.currentTime = initial.window.first;
              flushSeek();
            }, firstSeekTimeoutMs);
          return;
        }
      }
      window.clearTimeout(initial.fallback);
      firstFrame.current = null;
      setTime(element.currentTime);
      if (!replay)
        setTrim({ start: element.currentTime, end: initial.window.last });
      setStartingVideo(false);
      setTapToLoad(false);
    }
    if (pendingSeek.current !== null) {
      const target = pendingSeek.current;
      pendingSeek.current = null;
      if (Math.abs(element.currentTime - target) > 0.001) {
        element.currentTime = target;
        return;
      }
    }
    setSettled(ready);
  }

  function seek(seconds: number, available = seekWindow) {
    if (!available || !video.current) return;
    const target = Math.max(available.first, Math.min(available.last, seconds));
    video.current.pause();
    setTime(target);
    setSettled(false);
    pendingSeek.current = target;
    flushSeek();
  }

  function clearClip() {
    const url = clipUrl.current;
    clipUrl.current = null;
    window.clearTimeout(firstFrame.current?.fallback);
    firstFrame.current = null;
    if (url) URL.revokeObjectURL(url);
    setStartingVideo(false);
    setTapToLoad(false);
    setSeekWindow(null);
    setSettled(false);
    pendingSeek.current = null;
    setClip(null);
  }

  function showClip(captured: Omit<Clip, "url">) {
    const url = URL.createObjectURL(captured.video);
    clipUrl.current = url;
    firstFrame.current = { url, seekStarted: false };
    setStartingVideo(true);
    setClip({ ...captured, url });
  }

  function cancelCapture() {
    captureRequest.current?.abort();
    captureRequest.current = null;
    setLoading(null);
  }
  function closePicker() {
    setWaitingForBuffer(false);
    setPickerOpen(false);
    cancelCapture();
    video.current?.pause();
    if (buffer || replay || selectedClipUrl.current !== clipUrl.current)
      clearClip();
    setFrozen(null);
  }

  async function capture(refresh = false) {
    if (captureRequest.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    captureRequest.current = controller;
    const previous =
      refresh && snapshot ? Date.parse(snapshot.capturedAt) : -Infinity;
    setLoading("loading");
    setStage("");
    setClipError("");
    dirty.current = false;
    endTouched.current = false;
    setWaitingForBuffer(false);
    snapshotNumber.current++;
    setDecodedAt(null);
    setFrozen(null);
    clearClip();
    const deadline = window.setTimeout(() => {
      if (captureRequest.current !== controller) return;
      cancelCapture();
      setClipError("Recent video took too long to load.");
    }, captureTimeoutMs);
    signal.addEventListener("abort", () => window.clearTimeout(deadline), {
      once: true,
    });
    try {
      if (buffer) {
        setStage("Connecting to Studio video…");
        if (refresh && !buffer.fresh()) buffer.requestConnection?.(true);
        const latest = buffer.snapshot().at(-1)?.at ?? -Infinity;
        // Cached flags remain useful while reconnecting. Replays must overlap
        // the live Studio recording, so never prepare one from a stale buffer.
        const after = Math.max(
          previous,
          !buffer.fresh() && (replay || refresh) ? latest : -Infinity,
        );
        const wait = AbortSignal.timeout(1800);
        let frames: PreviewFrame[] | undefined;
        try {
          frames = await buffer.flagFrames(
            AbortSignal.any([signal, wait]),
            after,
          );
        } catch (error) {
          signal.throwIfAborted();
          if (!wait.aborted || error !== wait.reason) throw error;
        }
        signal.throwIfAborted();
        if (frames) {
          const newest = frames[frames.length - 1].at;
          const duration = (newest - frames[0].at) / 1000;
          const first = replay ? Math.max(0, duration - 60) : 0;
          const initialOrigin = frames[0].at;
          setFrozen({
            frames,
            clipOffset: 0,
            first,
            last: duration,
            capturedAt: new Date(newest).toISOString(),
            duration,
            age: Math.ceil(buffer.ageMs() / 1000),
          });
          setPreviewTime(duration);
          setTrim({ start: replay ? first : duration, end: duration });
          if (!replay) {
            setWaitingForBuffer(!buffer.fresh());
            return;
          }
          setStage("Preparing replay…");
          const prepared = await prepareCoachReplay(
            gameId,
            AbortSignal.any([signal, AbortSignal.timeout(26000)]),
          );
          signal.throwIfAborted();
          const at = Date.parse(prepared.capturedAt);
          const clipStart = at - prepared.duration * 1000;
          // Include pictures that arrived during negotiation. Keep edits on
          // the same Studio-clock frame when rebasing to the saved OBS clip.
          const available = buffer
            .snapshot()
            .filter(
              (frame) =>
                frame.at >= clipStart + prepared.minimum * 1000 - 0.01 &&
                frame.at <= at,
            );
          const low = Math.max(
            prepared.minimum,
            prepared.duration - 60,
            ((available[0]?.at ?? at) - clipStart) / 1000,
          );
          const high = prepared.duration;
          if (
            available.length >= 2 &&
            high - low >= 0.25 &&
            at - available[available.length - 1].at < 1500
          ) {
            const offset = (initialOrigin - clipStart) / 1000;
            // Continue a gesture in the coordinate system where it began.
            // Only convert handles to the OBS file clock at submission.
            const lower = Math.round((low - offset) * 1000) / 1000;
            const upper = Math.round((high - offset) * 1000) / 1000;
            const edited = dirty.current;
            const editedEnd = endTouched.current;
            setTrim((old) => {
              if (!edited) return { start: lower, end: upper };
              const start = Math.min(upper - 0.25, Math.max(lower, old.start));
              return {
                start,
                end: editedEnd
                  ? Math.min(upper, Math.max(start + 0.25, old.end))
                  : upper,
              };
            });
            setPreviewTime((old) =>
              edited ? Math.min(upper, Math.max(lower, old)) : upper,
            );
            setFrozen({
              ...prepared,
              frames: available,
              clipOffset: offset,
              first: lower,
              last: upper,
              age: 0,
            });
            return;
          }
          if (dirty.current)
            throw Error(
              "That selection is outside Studio’s replay window. Refresh video.",
            );
          setFrozen(null);
        }
      }
      // A download is a last resort. If the rolling feed recovers first,
      // abandon the transfer and use those pictures immediately.
      if (buffer && !replay && !buffer.fresh()) setWaitingForBuffer(true);
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const captured = await loadClip(gameId, signal, (message) => {
            if (!signal.aborted) setStage(message);
          });
          signal.throwIfAborted();
          setWaitingForBuffer(false);
          showClip(captured);
          return;
        } catch (error) {
          if (signal.aborted) return;
          if (error instanceof ClipAccessError || attempt) throw error;
          setStage("");
          setLoading("retrying");
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        if (!(error instanceof ClipAccessError)) {
          buffer?.requestConnection?.();
          if (buffer && !buffer.fresh()) setWaitingForBuffer(true);
        } else setWaitingForBuffer(false);
        setClipError(
          error instanceof Error && !error.message.includes("method handler")
            ? error.message
            : "Studio video disconnected. Refresh video to reconnect.",
        );
      }
    } finally {
      window.clearTimeout(deadline);
      if (captureRequest.current === controller) {
        captureRequest.current = null;
        setLoading(null);
      }
    }
  }
  useEffect(() => {
    if (!pickerOpen || !waitingForBuffer || !buffer) return;
    let resumed = false;
    function recover() {
      if (resumed || dirty.current || !buffer?.fresh()) return;
      resumed = true;
      cancelCapture();
      void capture();
    }
    const off = buffer.subscribe(recover);
    recover();
    return off;
    // The waiting state is scoped to this open picker and this game.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerOpen, waitingForBuffer, buffer]);
  function change(handle: keyof ReplayRange, value: number) {
    if (!bounds) return;
    dirty.current = true;
    if (handle === "end") endTouched.current = true;
    setWaitingForBuffer(false);
    const min = handle === "start" ? bounds.first : trim.start + 0.25;
    const max =
      handle === "end"
        ? (frozen?.last ?? bounds.duration)
        : !replay
          ? bounds.last
          : trim.end - 0.25;
    const selected = Math.max(min, Math.min(max, value));
    setTrim({ ...trim, [handle]: selected });
    if (frozen) setPreviewTime(selected);
    else seek(selected);
  }
  function refresh() {
    const element = video.current;
    const initial = firstFrame.current;
    if (element && initial && tapToLoad) {
      window.clearTimeout(initial.fallback);
      initial.preferFirst ||= initial.seekStarted;
      initial.seekStarted = false;
      initial.window = undefined;
      element.load();
      void element.play().catch(() => undefined);
    } else void capture(true);
  }
  function chooseStart() {
    if (!ready || !snapshot || !bounds) return false;
    if (
      !frozen &&
      (!video.current ||
        video.current.seeking ||
        !video.current.paused ||
        pendingSeek.current !== null)
    )
      return false;
    if (replay) {
      const offset = frozen?.clipOffset ?? 0;
      onChoose(
        snapshot,
        trim.start + offset,
        snapshot.duration,
        trim.end + offset,
      );
    } else if (frozen && frozenFrame) {
      onChoose(
        { ...frozen, output: frozenFrame.output },
        (frozenFrame.at - origin) / 1000,
        frozen.duration,
      );
    } else if (clip) {
      if (preload) {
        chosen.current = time;
        selectedClipUrl.current = clip.url;
      }
      onChoose(clip, time, bounds.duration);
    }
  }
  useEffect(() => {
    if (preload && !buffer) void capture();
    return () => {
      captureRequest.current?.abort();
      captureRequest.current = null;
    };
    // The picker is keyed by game and mounts when the coach enables flagging.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameId, preload, buffer]);
  return (
    <EntryOverlay
      title={title}
      autoOpen={autoOpen}
      doneLabel={doneLabel}
      doneDisabled={!ready}
      onOpen={() => {
        setPickerOpen(true);
        if (!clip) void capture();
        else if (
          chosen.current !== null &&
          selectedClipUrl.current === clip.url
        )
          seek(chosen.current);
      }}
      onDone={chooseStart}
      onClose={closePicker}
    >
      {loading && (
        <p role="status">
          {stage ||
            (loading === "loading"
              ? "Loading recent video…"
              : "Retrying recent video…")}
        </p>
      )}
      {startingVideo && !loading && (
        <p role="status">
          {tapToLoad
            ? "Tap Refresh video to open the clip."
            : "Opening recent video…"}
        </p>
      )}
      {clipError && <p role="alert">{clipError}</p>}
      {frozen && frozen.age >= 4 && (
        <p>Buffered footage ended {frozen.age} seconds before opening.</p>
      )}
      {pickerOpen && frozenFrame && (
        <BufferedPicture frame={frozenFrame} onFrame={setDecodedAt} />
      )}
      {clip && (
        <video
          key={clip.url}
          className="shot-flag-video"
          ref={video}
          src={clip.url}
          playsInline
          muted
          preload={pickerOpen ? "auto" : "none"}
          onLoadedMetadata={({ currentTarget }) => {
            const initial = firstFrame.current;
            if (!initial || initial.url !== currentTarget.src) return;
            const mediaDuration = currentTarget.duration;
            const duration =
              Number.isFinite(mediaDuration) && mediaDuration > 0
                ? Math.min(mediaDuration, clip.duration)
                : clip.duration;
            // Leave room for the video track to end before the audio.
            const last = Math.max(0, duration - 0.5);
            const first = Math.min(clip.minimum, last);
            const available = { first, last, duration };
            initial.window = available;
            setSeekWindow(available);
            setTrim({
              start: replay ? Math.max(first, duration - 60) : last,
              end: replay ? duration : last,
            });
            flushSeek();
          }}
          onLoadedData={flushSeek}
          onCanPlay={flushSeek}
          onPlaying={flushSeek}
          onSeeking={() => setSettled(false)}
          onSeeked={flushSeek}
          onPause={flushSeek}
          onError={({ currentTarget }) => {
            if (
              currentTarget !== video.current ||
              currentTarget.src !== clipUrl.current
            )
              return;
            clearClip();
            setClipError(videoError);
          }}
        />
      )}
      {bounds && !startingVideo ? (
        <ReplayTimeline
          key={snapshotNumber.current}
          first={bounds.first}
          last={replay && !frozen ? bounds.duration : bounds.last}
          range={trim}
          replay={replay}
          label={positionLabel ?? (replay ? "Replay start" : "Shot start")}
          onChange={change}
          onRefresh={refresh}
          refreshing={!!loading}
        />
      ) : (
        <button
          type="button"
          onClick={refresh}
          disabled={!!loading || (startingVideo && !tapToLoad)}
        >
          Refresh video
        </button>
      )}
    </EntryOverlay>
  );
}
