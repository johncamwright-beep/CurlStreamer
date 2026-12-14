import { useState } from "react";
import FlagScrubSlider from "./FlagScrubSlider";

export type ReplayRange = { start: number; end: number };
const fineSeconds = 30;

export default function ReplayTimeline({
  first,
  last,
  range,
  replay,
  label,
  onChange,
  onRefresh,
  refreshing,
}: {
  first: number;
  last: number;
  range: ReplayRange;
  replay: boolean;
  label: string;
  onChange: (handle: keyof ReplayRange, time: number) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  const [center, setCenter] = useState<number | null>(null);
  const [active, setActive] = useState<keyof ReplayRange>(
    replay ? "end" : "start",
  );
  const zoomed = center !== null;
  const from = zoomed
    ? Math.max(first, Math.min(last - fineSeconds, center - fineSeconds / 2))
    : first;
  const to = zoomed ? Math.min(last, from + fineSeconds) : last;
  const percent = (t: number) =>
    Math.min(
      100,
      Math.max(0, ((t - from) / Math.max(0.001, to - from)) * 100),
    ) + "%";
  function handle(key: keyof ReplayRange) {
    return (
      <FlagScrubSlider
        first={from}
        last={to}
        time={range[key]}
        newest={last}
        end={key === "end"}
        label={key === "end" ? "Replay end" : label}
        onSeek={(value) => {
          setActive(key);
          if (zoomed && (value < from || value > to)) setCenter(value);
          onChange(key, value);
        }}
      />
    );
  }
  return (
    <div className="shot-flag-timeline" data-replay={replay}>
      <div className="scrub-readout">
        <span>
          {active === "end" ? "End" : "Start"} ·{" "}
          {Math.max(0, last - range[active]).toFixed(2)} s back
        </span>
        {replay && <span>{(range.end - range.start).toFixed(2)} s clip</span>}
      </div>
      {handle("start")}
      {replay && handle("end")}
      <div className="scrub-rail">
        <span
          style={{
            left: percent(range.start),
            right: "calc(100% - " + percent(range.end) + ")",
          }}
        />
      </div>
      <div className="scrub-tools">
        <button type="button" onClick={onRefresh} disabled={refreshing}>
          Refresh video
        </button>
        <button
          type="button"
          disabled={last - first <= fineSeconds && !zoomed}
          onClick={() => setCenter(zoomed ? null : range[active])}
        >
          {zoomed ? "Extended" : "Fine"}
        </button>
      </div>
    </div>
  );
}
