import type { AnalysisShot } from "./advanced-analysis";
import { difficultyLabels } from "./difficulty";
import { subtypeFor, weightLabels } from "./shot-subtypes";
import { outcomeLabel, taggedMissLabels } from "./report-misses";
import { rockNumber } from "./lineup";
import type { StandaloneReview } from "./standalone-review";

export type ShotMetric = { label: string; value: string };
export function flagShotMetrics(shot: AnalysisShot): ShotMetric[] {
  const metrics: ShotMetric[] = [];
  function add(label: string, value: string | undefined | null) {
    if (value) metrics.push({ label, value });
  }
  add("Shot", shot.type);
  add("Subtype", subtypeFor(shot.type, shot.shotSubtype)?.name);
  add("Called weight", weightLabels[shot.intendedWeight ?? ""]);
  add("Observed destination", weightLabels[shot.observedDestination ?? ""]);
  add(
    "Handle / target",
    shot.turn &&
      (shot.turn.startsWith("CCW") ? "Counterclockwise" : "Clockwise") +
        " · " +
        shot.turn,
  );
  add("Difficulty", shot.difficulty && difficultyLabels[shot.difficulty]);
  add("Execution", shot.execution && outcomeLabel(shot.execution));
  add("Grade", shot.grade == null ? null : shot.grade + "/5");
  add("Miss reasons", taggedMissLabels(shot).join(", "));
  add("Line", shot.line);
  add("Release", shot.release);
  add(
    "Technical",
    [
      ...new Set(
        [shot.technical, ...(shot.additionalTechnical ?? [])].filter(Boolean),
      ),
    ].join(", "),
  );
  add("Excluded", shot.excluded);
  return metrics;
}

/** A team rock is numbered 1–8 across the lineup. A player's stone is numbered 1–2. */
export function linkedFlagShot(
  gameId: string,
  review: StandaloneReview,
  shots: AnalysisShot[],
) {
  const candidates = shots.filter(
    (s) =>
      s.gameId === gameId &&
      (review.audience === "team" || s.playerId === review.playerId),
  );
  if (review.linkedShotId)
    return candidates.find((s) => s.id === review.linkedShotId);
  if (!review.shotContext) return undefined;
  const { end, shot } = review.shotContext;
  const matches = candidates.filter(
    (s) => s.end === end && rockNumber(s) === shot,
  );
  return matches.length === 1 ? matches[0] : undefined;
}
