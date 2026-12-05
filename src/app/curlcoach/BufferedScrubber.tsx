"use client";
import { useEffect, useLayoutEffect, useState } from "react";
import type { PreviewFrame } from "@/lib/curlcoach/rolling-preview";
import FlagScrubSlider, { flagNudgeSeconds } from "./FlagScrubSlider";

const ignoreFrame = () => {};
export function BufferedPicture({
  frame,
  onFrame,
}: {
  frame: PreviewFrame;
  onFrame: (at: number | null) => void;
}) {
  const [image, setImage] = useState<{ url: string; at: number }>();
  const [loaded, setLoaded] = useState<number | null>(null);
  useLayoutEffect(() => {
    onFrame(loaded === frame.at ? loaded : null);
  }, [loaded, frame.at, onFrame]);
  useEffect(() => {
    const url = URL.createObjectURL(frame.jpeg);
    setImage({ url, at: frame.at });
    return () => URL.revokeObjectURL(url);
  }, [frame]);
  return image ? (
    <img
      className="shot-flag-video"
      src={image.url}
      alt="Selected Studio frame"
      onLoad={() => {
        if (image.at === frame.at) setLoaded(frame.at);
      }}
      onError={() => setLoaded(null)}
    />
  ) : null;
}
export default function BufferedScrubber({
  frames,
  label,
  initial,
  onFrame,
}: {
  frames: PreviewFrame[];
  label: string;
  initial?: number;
  onFrame: (at: number | null) => void;
}) {
  const first = frames[0].at / 1000,
    last = frames[frames.length - 1].at / 1000;
  const [time, setTime] = useState(initial ?? last);
  const [full, setFull] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [fineCenter, setFineCenter] = useState(last);
  const position = Math.min(last, Math.max(first, time));
  const frame =
    frames.findLast((f) => f.at <= position * 1000 + 0.01) ?? frames[0];
  useLayoutEffect(() => {
    if (playing) onFrame(null);
  }, [playing, onFrame]);
  useEffect(() => {
    if (!playing) return;
    const started = performance.now(),
      from = time;
    const timer = setInterval(() => {
      const next = Math.min(last, from + (performance.now() - started) / 1000);
      setTime(next);
      setFineCenter(next);
      if (next === last) setPlaying(false);
    }, 100);
    return () => clearInterval(timer);
    // Playback uses elapsed time from the instant Play was pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, last]);
  const fineFirst = Math.max(first, Math.min(last - 20, fineCenter - 10));
  function seek(next: number) {
    setPlaying(false);
    setTime(Math.max(first, Math.min(last, next)));
  }
  const back = last - position;
  const description =
    back < 0.005 ? "Newest frame" : `${back.toFixed(2)} seconds back`;
  return (
    <>
      <BufferedPicture
        frame={frame}
        onFrame={playing ? ignoreFrame : onFrame}
      />
      <div className="shot-flag-timeline">
        <div className="shot-flag-timeline-header">
          <span>
            {label} · {description}
          </span>
          {last - first > 20 && (
            <button
              type="button"
              onClick={() => {
                setFineCenter(time);
                setFull(!full);
              }}
            >
              {full ? "Fine scrub" : "Full clip"}
            </button>
          )}
        </div>
        <FlagScrubSlider
          label={label}
          first={full ? first : fineFirst}
          last={full ? last : Math.min(last, fineFirst + 20)}
          time={position}
          description={description}
          onSeek={seek}
        />
      </div>
      <div className="shot-flag-playback">
        <button
          type="button"
          onClick={() => {
            seek(time - flagNudgeSeconds);
            setFineCenter(time);
          }}
        >
          −0.25 s
        </button>
        <button
          type="button"
          onClick={() => {
            if (!playing && time >= last) setTime(full ? first : fineFirst);
            setPlaying(!playing);
          }}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          onClick={() => {
            seek(time + flagNudgeSeconds);
            setFineCenter(time);
          }}
        >
          +0.25 s
        </button>
      </div>
    </>
  );
}
