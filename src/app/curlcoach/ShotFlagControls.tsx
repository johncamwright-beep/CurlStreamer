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
        <div
          role="group"
          aria-label="Flag audience"
          className="chart-flag-audience"
        >
          <button
            type="button"
            aria-pressed={audience === "player"}
            disabled={disabled || !playerName}
            onClick={() => onAudience("player")}
          >
            {playerName ? `Player · ${playerName}` : "Player"}
          </button>
          <button
            type="button"
            aria-pressed={audience === "team"}
            disabled={disabled}
            onClick={() => onAudience("team")}
          >
            Team
          </button>
        </div>
      )}
      {enabled && (
        <div
          role="group"
          aria-label="Flag type"
          className="chart-flag-audience"
        >
          {(["miss", "highlight"] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              disabled={disabled}
              aria-pressed={details.kind === kind}
              onClick={() => {
                if (details.kind !== kind) onDetails({ kind });
              }}
            >
              {kind === "miss" ? "Miss" : "Highlight"}
            </button>
          ))}
        </div>
      )}
      {enabled && details.kind === "highlight" && (
        <fieldset className="chart-flag-feedback" disabled={disabled}>
          <legend>Positive feedback</legend>
          {Object.entries(positiveFeedbackLabels).map(([id, label]) => {
            const selected = details.positiveFeedback ?? [];
            return (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    onDetails({
                      ...details,
                      positiveFeedback: e.target.checked
                        ? [...selected, id]
                        : selected.filter((value) => value !== id),
                    })
                  }
                />
                {label}
              </label>
            );
          })}
        </fieldset>
      )}
    </div>
  );
}
