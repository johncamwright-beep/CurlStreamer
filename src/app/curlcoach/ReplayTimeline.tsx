import { useState } from "react";
import FlagScrubSlider, { flagNudgeSeconds } from "./FlagScrubSlider";

export type ReplayRange = { start?: number; end?: number };
type Handle = "start" | "end";

export default function ReplayTimeline({
  first,
  last,
  range,
  onChange,
  playing,
  canPlay,
  onPlay,
}: {
  first: number;
  last: number;
  range: ReplayRange;
  playing: boolean;
  canPlay: boolean;
  onPlay: () => void;
  onChange: (range: ReplayRange, preview: number) => void;
}) {
  const [active, setActive] = useState<Handle>("start");
  const [full, setFull] = useState(false);
  const [center, setCenter] = useState(last);
  const viewFirst = full
    ? first
    : Math.max(first, Math.min(last - 20, center - 10));
  const viewLast = full ? last : Math.min(last, viewFirst + 20);
  const gap = Math.min(flagNudgeSeconds, last - first);
  const start = range.start ?? Math.min(viewFirst, (range.end ?? last) - gap);
  const end = range.end ?? Math.max(viewLast, start + gap);
  function select(handle: Handle, value: number) {
    const position =
      handle === "start"
        ? Math.max(first, Math.min((range.end ?? last) - gap, value))
        : Math.min(last, Math.max((range.start ?? first) + gap, value));
    setActive(handle);
    onChange({ ...range, [handle]: position }, position);
    if (position < viewFirst || position > viewLast) setCenter(position);
  }
  const value = active === "start" ? start : end;
  return (
    <div className="shot-flag-timeline replay-trim">
      <div className="replay-handle-labels">
        {(["start", "end"] as const).map((handle) => (
          <button
            key={handle}
            type="button"
            data-handle={handle}
            aria-pressed={active === handle}
            onClick={() => select(handle, handle === "start" ? start : end)}
          >
            {handle === "start" ? "Start" : "End"} ·{" "}
            {range[handle] === undefined
              ? "Set"
              : `${range[handle].toFixed(2)} s`}
          </button>
        ))}
      </div>
      <div className="replay-range-track">
        {(["start", "end"] as const).map((handle) => {
          const position = handle === "start" ? start : end;
          return (
            <div
              key={handle}
              className="replay-range-handle"
              data-handle={handle}
              data-active={active === handle}
            >
              <FlagScrubSlider
                label={`Replay ${handle}`}
                first={viewFirst}
                last={viewLast}
                time={Math.min(viewLast, Math.max(viewFirst, position))}
                description={`${position.toFixed(2)} seconds`}
                onSeek={(next) => select(handle, next)}
              />
            </div>
          );
        })}
      </div>
      <div className="shot-flag-playback">
        <button
          type="button"
          aria-label="−0.25 seconds"
          onClick={() => select(active, value - flagNudgeSeconds)}
        >
          −0.25 s
        </button>
        {last - first > 20 ? (
          <button
            type="button"
            onClick={() => {
              setCenter(value);
              setFull(!full);
            }}
          >
            {full ? "Fine scrub" : "Full clip"}
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          aria-label="+0.25 seconds"
          onClick={() => select(active, value + flagNudgeSeconds)}
        >
          +0.25 s
        </button>
      </div>
      <button type="button" onClick={onPlay} disabled={!canPlay}>
        {playing ? "Pause preview" : "Preview selection"}
      </button>
    </div>
  );
}
