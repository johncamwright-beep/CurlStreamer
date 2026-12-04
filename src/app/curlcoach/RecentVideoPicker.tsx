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
import BufferedScrubber, { BufferedPicture } from "./BufferedScrubber";
import EntryOverlay from "./EntryOverlay";
import FlagScrubSlider, { flagNudgeSeconds } from "./FlagScrubSlider";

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
const fineScrubSeconds = 20;
const videoError = "Video could not play. Try loading recent video again.";

export default function RecentVideoPicker({
  gameId,
  loadClip,
  title,
  doneLabel,
  positionLabel = "Shot start",
  preload = false,
  autoOpen = false,
  buffer,
  replay = false,
  onChoose,
  onUseOpenTime,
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
  onUseOpenTime?: (openedAt: string) => void;
  onChoose: (
    clip: Pick<Clip, "capturedAt" | "replayId">,
    time: number,
    duration: number,
    endTime?: number,
  ) => void;
}) {
  const [frozen, setFrozen] = useState<{
    frames: PreviewFrame[];
    capturedAt: string;
    duration: number;
    replayId?: string;
    bufferedAge?: number;
  } | null>(null);
  const [trim, setTrim] = useState<ReplayRange>({});
  const [previewTime, setPreviewTime] = useState<number | null>(null);
  const [decodedAt, setDecodedAt] = useState<number | null>(null);
  const [stage, setStage] = useState("");
  const [offerDownload, setOfferDownload] = useState(false);
  const openedAt = useRef("");
  const [canMarkTime, setCanMarkTime] = useState(false);
  const frozenSelection = useRef<number | null>(null);
  const snapshotNumber = useRef(0);
  const [clip, setClip] = useState<Clip | null>(null);
  const [time, setTime] = useState(0);
  const [seekWindow, setSeekWindow] = useState<SeekWindow | null>(null);
  const [fullClip, setFullClip] = useState(false);
  const [fineStart, setFineStart] = useState<number | null>(null);
  const [settled, setSettled] = useState(false);
  const [playing, setPlaying] = useState(false);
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
  const frozenOrigin = frozen
    ? Date.parse(frozen.capturedAt) / 1000 - frozen.duration
    : 0;
  const frozenFrame =
    frozen &&
    (frozen.frames.findLast(
      (frame) =>
        frame.at / 1000 <= (previewTime ?? Infinity) + frozenOrigin + 0.00001,
    ) ??
      frozen.frames[0]);
  const bounds =
    replay &&
    (frozen?.replayId
      ? {
          first: frozen.frames[0].at / 1000 - frozenOrigin,
          last:
            frozen.frames[frozen.frames.length - 1].at / 1000 - frozenOrigin,
        }
      : seekWindow);
  const trimValid =
    bounds &&
    trim.start !== undefined &&
    trim.end !== undefined &&
    Math.round(trim.start * 1000) < Math.round(trim.end * 1000) &&
    trim.start >= bounds.first &&
    trim.end <= bounds.last;
  const canZoom =
    seekWindow && seekWindow.last - seekWindow.first > fineScrubSeconds;
  const sliderFirst = seekWindow
    ? fullClip || !canZoom
      ? seekWindow.first
      : (fineStart ?? seekWindow.last - fineScrubSeconds)
    : 0;
  const sliderLast = seekWindow
    ? fullClip || !canZoom
      ? seekWindow.last
      : Math.min(seekWindow.last, sliderFirst + fineScrubSeconds)
    : 0;
  const secondsBack = seekWindow ? Math.max(0, seekWindow.last - time) : 0;
  const seekLabel =
    secondsBack < 0.005
      ? "Newest frame"
      : `${secondsBack.toFixed(2)} seconds back`;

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

  useEffect(() => {
    if (
      !replay ||
      !frozen ||
      !playing ||
      trim.start === undefined ||
      trim.end === undefined
    )
      return;
    const start = trim.start,
      end = trim.end,
      began = performance.now();
    setPreviewTime(start);
    const timer = window.setInterval(() => {
      const position = Math.min(
        end,
        start + (performance.now() - began) / 1000,
      );
      setPreviewTime(position);
      if (position >= end) setPlaying(false);
    }, 100);
    return () => window.clearInterval(timer);
  }, [replay, frozen, playing, trim]);

  function previewReplay() {
    if (!trimValid || trim.start === undefined) return;
    const element = video.current;
    if (frozen) setPlaying(!playing);
    else if (element) {
      if (playing) element.pause();
      else {
        seek(trim.start);
        void element.play().catch(() => setPlaying(false));
      }
    }
  }

  function movePlayhead(target: number, available: SeekWindow) {
    setTime(target);
    const latestStart = Math.max(
      available.first,
      available.last - fineScrubSeconds,
    );
    setFineStart((previous) => {
      const first = previous ?? latestStart;
      if (target >= first && target <= first + fineScrubSeconds)
        return previous;
      return Math.max(
        available.first,
        Math.min(latestStart, target - fineScrubSeconds / 2),
      );
    });
  }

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
      movePlayhead(element.currentTime, initial.window);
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
    movePlayhead(target, available);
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
    setFullClip(false);
    setFineStart(null);
    setSettled(false);
    setPlaying(false);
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

  async function capture(download = false) {
    if (captureRequest.current) return;
    const controller = new AbortController();
    captureRequest.current = controller;
    setLoading("loading");
    setClipError("");
    setStage("");
    setPlaying(false);
    video.current?.pause();
    setTrim({});
    setPreviewTime(null);
    setOfferDownload(false);
    let offerTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = window.setTimeout(() => {
      if (captureRequest.current !== controller) return;
      cancelCapture();
      setCanMarkTime(true);
      setClipError("Recent video took too long to load.");
    }, captureTimeoutMs);
    controller.signal.addEventListener(
      "abort",
      () => window.clearTimeout(deadline),
      { once: true },
    );
    try {
      let frames: PreviewFrame[] | undefined;
      if (buffer && !replay && !download) {
        setStage(
          frozen || clip
            ? "Waiting for newer footage…"
            : "Waiting for Studio frames…",
        );
        offerTimer = setTimeout(() => {
          if (!controller.signal.aborted) {
            setOfferDownload(true);
            setCanMarkTime(true);
          }
        }, 3500);
        const latest =
          frozen?.frames.at(-1)?.at ??
          (clip ? Date.parse(clip.capturedAt) : undefined);
        // A suspended phone may rejoin before Studio has delivered a picture.
        // Give the on-device buffer first chance, then use the native clip.
        const frameWait = AbortSignal.timeout(7000);
        try {
          frames = await buffer.flagFrames(
            AbortSignal.any([controller.signal, frameWait]),
            latest,
          );
        } catch (error) {
          controller.signal.throwIfAborted();
          if (!frameWait.aborted || error !== frameWait.reason) throw error;
        }
        clearTimeout(offerTimer);
        controller.signal.throwIfAborted();
        setOfferDownload(false);
      } else if (!download && buffer?.playable()) {
        frames = buffer.snapshot();
      } else if (replay) {
        buffer?.requestConnection?.();
      }
      if (frames) {
        try {
          let available = frames;
          let at = frames[frames.length - 1].at;
          let duration = (at - frames[0].at) / 1000;
          let replayId: string | undefined;
          if (replay) {
            const recent = frames.filter((frame) => frame.at >= at - 59500);
            clearClip();
            setDecodedAt(null);
            frozenSelection.current = null;
            snapshotNumber.current++;
            setFrozen({
              frames: recent,
              capturedAt: new Date(at).toISOString(),
              duration,
            });
            setStage("Preparing full-quality replay in Studio…");
            const prepared = await prepareCoachReplay(
              gameId,
              AbortSignal.any([controller.signal, AbortSignal.timeout(26000)]),
            );
            at = Date.parse(prepared.capturedAt);
            duration = prepared.duration;
            replayId = prepared.replayId;
            const first = at - (duration - prepared.minimum) * 1000;
            available = frames.filter(
              (frame) => frame.at >= first && frame.at <= at - 250,
            );
          }
          controller.signal.throwIfAborted();
          if (available.length >= 2) {
            if (!replay) {
              clearClip();
              setDecodedAt(null);
              frozenSelection.current = null;
              snapshotNumber.current++;
            }
            setFrozen({
              frames: available,
              capturedAt: new Date(at).toISOString(),
              duration,
              replayId,
              bufferedAge: buffer
                ? Math.floor(buffer.ageMs() / 1000)
                : undefined,
            });
            return;
          }
          setClipError(
            "These frames are outside Studio’s replay window. Refresh recent video.",
          );
          return;
        } catch (error) {
          if (!controller.signal.aborted)
            setClipError(
              error instanceof Error
                ? error.message
                : "Studio could not prepare the replay.",
            );
          return;
        }
      }
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const captured = await loadClip(
            gameId,
            controller.signal,
            (message) => {
              if (!controller.signal.aborted) setStage(message);
            },
          );
          controller.signal.throwIfAborted();
          clearClip();
          setFrozen(null);
          showClip(captured);
          return;
        } catch (error) {
          if (controller.signal.aborted) return;
          if (error instanceof ClipAccessError) {
            setCanMarkTime(false);
            setClipError(error.message);
            return;
          }
          if (attempt === 0) {
            setStage("");
            setLoading("retrying");
          } else {
            setCanMarkTime(true);
            setClipError(
              error instanceof Error
                ? error.message
                : "Could not load recent video.",
            );
          }
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setCanMarkTime(!(error instanceof ClipAccessError));
        setClipError(
          error instanceof Error
            ? error.message
            : "Could not load recent video.",
        );
      }
    } finally {
      clearTimeout(offerTimer);
      window.clearTimeout(deadline);
      if (captureRequest.current === controller) {
        captureRequest.current = null;
        setLoading(null);
      }
    }
  }

  function cancelCapture() {
    captureRequest.current?.abort();
    captureRequest.current = null;
    setLoading(null);
  }

  function closePicker() {
    setPickerOpen(false);
    setPlaying(false);
    cancelCapture();
    video.current?.pause();
    if (replay || selectedClipUrl.current !== clipUrl.current) clearClip();
    if (!preload || frozenSelection.current === null) setFrozen(null);
    if (replay) {
      setTrim({});
      setPreviewTime(null);
    }
  }

  function failVideo(element: HTMLVideoElement) {
    if (element !== video.current || element.src !== clipUrl.current) return;
    clearClip();
    setClipError(videoError);
  }

  function chooseStart() {
    if (replay) {
      const snapshot = frozen ?? clip;
      if (
        !snapshot?.replayId ||
        !trimValid ||
        trim.start === undefined ||
        trim.end === undefined ||
        loading ||
        playing ||
        clipError ||
        (frozen
          ? decodedAt !== frozenFrame?.at
          : !settled || startingVideo || video.current?.seeking)
      )
        return false;
      onChoose(snapshot, trim.start, snapshot.duration, trim.end);
      return;
    }
    if (frozen) {
      if (
        decodedAt === null ||
        loading ||
        (replay && clipError) ||
        (replay && !frozen.replayId) ||
        !frozen.frames.some((frame) => frame.at === decodedAt)
      )
        return false;
      frozenSelection.current = decodedAt;
      onChoose(
        frozen,
        frozen.duration - (Date.parse(frozen.capturedAt) - decodedAt) / 1000,
        frozen.duration,
      );
      return;
    }
    const element = video.current;
    if (
      !clip ||
      !seekWindow ||
      !element ||
      loading ||
      startingVideo ||
      !settled ||
      element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      element.seeking ||
      !element.paused ||
      pendingSeek.current !== null
    )
      return false;
    const selected = Math.max(
      seekWindow.first,
      Math.min(seekWindow.last, time),
    );

    if (preload) {
      selectedClipUrl.current = clip.url;
      chosen.current = selected;
    }
    onChoose(clip, selected, seekWindow.duration);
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
      doneDisabled={
        !!loading ||
        (frozen
          ? decodedAt === null
          : startingVideo || !seekWindow || !settled || playing) ||
        (replay &&
          (playing ||
            !!clipError ||
            !trimValid ||
            (!!frozen && decodedAt !== frozenFrame?.at)))
      }
      onOpen={() => {
        openedAt.current = new Date().toISOString();
        setCanMarkTime(false);
        setPickerOpen(true);
        if (!clip && !frozen) void capture();
        else if (
          chosen.current !== null &&
          clip &&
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
      {startingVideo && !loading && <p role="status">Opening recent video…</p>}
      {tapToLoad && startingVideo && (
        <button
          type="button"
          onClick={() => {
            const element = video.current;
            const initial = firstFrame.current;
            if (!element || !initial) return;
            window.clearTimeout(initial.fallback);
            initial.preferFirst ||= initial.seekStarted;
            initial.seekStarted = false;
            initial.window = undefined;
            element.load();
            void element.play().catch(() => undefined);
          }}
        >
          Tap to load video
        </button>
      )}
      {clipError && <p role="alert">{clipError}</p>}
      {pickerOpen && onUseOpenTime && canMarkTime && !clip && !frozen && (
        <button
          type="button"
          onClick={(event) => {
            onUseOpenTime(openedAt.current);
            event.currentTarget.closest("dialog")?.close();
          }}
        >
          Use time I opened video
        </button>
      )}
      {!!frozen?.bufferedAge && frozen.bufferedAge >= 4 && (
        <p>
          Buffered footage ended {frozen.bufferedAge} seconds before opening.
        </p>
      )}
      {pickerOpen && replay && frozenFrame && (
        <BufferedPicture frame={frozenFrame} onFrame={setDecodedAt} />
      )}
      {pickerOpen && frozen && !replay && (
        <BufferedScrubber
          key={snapshotNumber.current}
          frames={frozen.frames}
          label={positionLabel}
          initial={
            frozenSelection.current === null
              ? undefined
              : frozenSelection.current / 1000
          }
          onFrame={setDecodedAt}
        />
      )}
      {clip && (
        <>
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
              flushSeek();
            }}
            onLoadedData={flushSeek}
            onCanPlay={flushSeek}
            onPlaying={flushSeek}
            onSeeking={() => setSettled(false)}
            onSeeked={flushSeek}
            onPlay={() => {
              if (!firstFrame.current) setPlaying(true);
            }}
            onPause={() => {
              setPlaying(false);
              flushSeek();
            }}
            onTimeUpdate={({ currentTarget }) => {
              if (
                !startingVideo &&
                pendingSeek.current === null &&
                currentTarget === video.current &&
                !currentTarget.paused &&
                !currentTarget.seeking &&
                seekWindow
              ) {
                const current = currentTarget.currentTime;
                if (replay && trim.end !== undefined && current >= trim.end)
                  seek(trim.end);
                else if (current > seekWindow.last) seek(seekWindow.last);
                else movePlayhead(current, seekWindow);
              }
            }}
            onError={({ currentTarget }) => failVideo(currentTarget)}
          />
          {!replay && !loading && !startingVideo && seekWindow && (
            <div className="shot-flag-timeline">
              <div className="shot-flag-timeline-header">
                <div>
                  <div>
                    {positionLabel} · {seekLabel}
                  </div>
                  {canZoom && !fullClip && <small>20-second view</small>}
                </div>
                {canZoom && (
                  <button type="button" onClick={() => setFullClip(!fullClip)}>
                    {fullClip ? "Fine scrub" : "Full clip"}
                  </button>
                )}
              </div>
              <FlagScrubSlider
                label={positionLabel}
                first={sliderFirst}
                last={sliderLast}
                time={time}
                description={seekLabel}
                onSeek={seek}
              />
            </div>
          )}
          {!replay && (
            <div className="shot-flag-playback">
              <button
                type="button"
                aria-label="−0.25 seconds"
                disabled={!!loading || startingVideo || !seekWindow}
                onClick={() => seek(time - flagNudgeSeconds)}
              >
                −0.25 s
              </button>
              <button
                type="button"
                disabled={
                  !!loading ||
                  startingVideo ||
                  !seekWindow ||
                  (!playing && !settled)
                }
                onClick={() => {
                  const element = video.current;
                  if (!element) return;
                  if (playing) seek(element.currentTime);
                  else
                    void element.play().catch((error: unknown) => {
                      if (!(
                        error instanceof DOMException &&
                        error.name === "AbortError"
                      ))
                        failVideo(element);
                    });
                }}
              >
                {playing ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                aria-label="+0.25 seconds"
                disabled={!!loading || startingVideo || !seekWindow}
                onClick={() => seek(time + flagNudgeSeconds)}
              >
                +0.25 s
              </button>
            </div>
          )}
        </>
      )}
      {pickerOpen &&
        replay &&
        bounds &&
        !loading &&
        !startingVideo &&
        !clipError && (
          <ReplayTimeline
            playing={playing}
            canPlay={!!trimValid}
            onPlay={previewReplay}
            key={frozen?.replayId ?? clip?.url}
            first={bounds.first}
            last={bounds.last}
            range={trim}
            onChange={(range, position) => {
              setPlaying(false);
              setTrim(range);
              if (frozen) setPreviewTime(position);
              else seek(position);
            }}
          />
        )}
      <button
        type="button"
        disabled={!!loading}
        onClick={() => {
          if (clipError) buffer?.requestConnection?.(true);
          void capture();
        }}
      >
        {clipError ? "Retry recent video" : "Refresh recent video"}
      </button>
      {offerDownload && loading && buffer && (
        <button type="button" onClick={() => buffer.requestConnection?.(true)}>
          Reconnect video
        </button>
      )}
      {offerDownload && (
        <button
          type="button"
          onClick={() => {
            cancelCapture();
            void capture(true);
          }}
        >
          Download clip from Studio
        </button>
      )}
    </EntryOverlay>
  );
}
