"use client";
import { useState } from "react";
import type { AnalysisShot } from "@/lib/curlcoach/advanced-analysis";
import type { StandaloneReview } from "@/lib/curlcoach/standalone-review";
import { rockNumber } from "@/lib/curlcoach/lineup";

export function LinkFlagShot({
  gameId,
  review,
  shots,
  onSaved,
}: {
  gameId: string;
  review: StandaloneReview;
  shots: AnalysisShot[];
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(review.linkedShotId ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const choices = shots
    .filter(
      (s) =>
        s.gameId === gameId &&
        (review.audience === "team" || s.playerId === review.playerId),
    )
    .sort((a, b) => a.end - b.end || rockNumber(a) - rockNumber(b));
  if (!choices.length) return <p>No matching charted shot.</p>;
  if (!open)
    return (
      <button type="button" className="btn" onClick={() => setOpen(true)}>
        {review.linkedShotId ? "Change linked shot" : "Link charted shot"}
      </button>
    );
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const res = await fetch("/api/curlcoach/local-review", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gameId, reviewId: review.id, shotId: id }),
      });
      if (!res.ok) throw Error("Could not link that shot.");
      await onSaved();
      setOpen(false);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Could not reload flag.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label>
        Charted shot{" "}
        <select
          value={id}
          disabled={busy}
          onChange={(e) => setId(e.target.value)}
        >
          <option value="">Choose shot</option>
          {choices.map((s) => (
            <option key={s.id} value={s.id}>
              End {s.end} · Rock {rockNumber(s)} · {s.type ?? s.position}
            </option>
          ))}
        </select>
      </label>
      <button
        className="btn"
        type="button"
        disabled={!id || busy}
        onClick={() => void save()}
      >
        Save link
      </button>
      <button
        className="btn"
        type="button"
        disabled={busy}
        onClick={() => setOpen(false)}
      >
        Cancel
      </button>
      {message && <span role="status">{message}</span>}
    </div>
  );
}
