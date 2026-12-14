"use client";
import {
  positiveFeedbackLabels,
  type FlagDetails,
} from "@/lib/curlcoach/flag-details";

export type FlagAudience = "player" | "team";

export default function ShotFlagControls({
  enabled,
  audience,
  playerName,
  disabled,
  onEnabled,
  onAudience,
  details,
  onDetails,
}: {
  enabled: boolean;
  audience: FlagAudience;
  playerName?: string;
  disabled?: boolean;
  onEnabled: (enabled: boolean) => void;
  onAudience: (audience: FlagAudience) => void;
  details: FlagDetails;
  onDetails: (details: FlagDetails) => void;
}) {
  return (
    <div className="chart-flag-controls">
      <button
        type="button"
        role="switch"
        aria-checked={enabled}
        disabled={disabled}
        className="chart-flag-switch"
        onClick={() => onEnabled(!enabled)}
      >
        Flag shot for review
        <span aria-hidden="true" />
      </button>
      {enabled && (
        <>
          <button
            type="button"
            role="switch"
            aria-label="Team flag"
            aria-checked={audience === "team"}
            disabled={disabled || !playerName}
            className="chart-flag-switch"
            onClick={() =>
              onAudience(audience === "player" ? "team" : "player")
            }
          >
            <b data-selected={audience === "player"}>
              {playerName ? `Player · ${playerName}` : "Player"}
            </b>
            <span aria-hidden="true" />
            <b data-selected={audience === "team"}>Team</b>
          </button>
          <button
            type="button"
            role="switch"
            aria-label="Highlight"
            aria-checked={details.kind === "highlight"}
            disabled={disabled}
            className="chart-flag-switch"
            onClick={() =>
              onDetails({
                kind: details.kind === "miss" ? "highlight" : "miss",
              })
            }
          >
            <b data-selected={details.kind === "miss"}>Miss</b>
            <span aria-hidden="true" />
            <b data-selected={details.kind === "highlight"}>Highlight</b>
          </button>
        </>
      )}
      {enabled && details.kind === "highlight" && (
        <div className="chart-flag-feedback">
          <label>
            Positive feedback
            <select
              value=""
              disabled={disabled}
              onChange={(event) => {
                const id = event.target.value;
                if (id)
                  onDetails({
                    ...details,
                    positiveFeedback: [...(details.positiveFeedback ?? []), id],
                  });
              }}
            >
              <option value="">Choose feedback</option>
              {Object.entries(positiveFeedbackLabels).map(([id, label]) => (
                <option
                  key={id}
                  value={id}
                  disabled={details.positiveFeedback?.includes(id)}
                >
                  {label}
                </option>
              ))}
            </select>
          </label>
          {details.positiveFeedback?.map((id) => (
            <button
              type="button"
              disabled={disabled}
              key={id}
              aria-label={`Remove ${positiveFeedbackLabels[id]}`}
              onClick={() =>
                onDetails({
                  ...details,
                  positiveFeedback: details.positiveFeedback?.filter(
                    (value) => value !== id,
                  ),
                })
              }
            >
              {positiveFeedbackLabels[id]} ×
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
