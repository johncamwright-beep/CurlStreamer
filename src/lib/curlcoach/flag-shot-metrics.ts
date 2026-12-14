import type { AnalysisShot } from "./advanced-analysis";
import { reportShotLabel } from "./report-shot-types";
import { difficultyIdentity, difficultyLabels } from "./difficulty";
import type { CoachGame } from "./event";
import { catalogue, label } from "./enhanced-catalog";
import { subtypeFor, weightLabels } from "./shot-subtypes";
import { outcomeLabel, taggedMissLabels } from "./report-misses";
import { rockNumber } from "./lineup";
import type { StandaloneReview } from "./standalone-review";

export type ShotMetric = { label: string; value: string };
export function flagShotMetrics(
  shot: AnalysisShot,
  combineSubtype = false,
): ShotMetric[] {
  const metrics: ShotMetric[] = [];
  function add(label: string, value: string | undefined | null) {
    if (value) metrics.push({ label, value });
  }
  add("Shot", combineSubtype ? reportShotLabel(shot) : shot.type);
  add("Position", shot.position);
  if (!combineSubtype)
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
  const reasons = taggedMissLabels(shot);
  add(
    "Miss reasons",
    reasons.length
      ? reasons.join(", ")
      : shot.resultAssessment === "assessed"
        ? "None tagged"
        : null,
  );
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
  add("Review category", shot.review);
  return metrics;
}

export function reportShotMetrics(
  game: CoachGame,
  end: number | null,
  shot?: AnalysisShot,
): ShotMetric[] {
  const metrics = shot ? flagShotMetrics(shot, true) : [];
  if (end !== null) {
    const prior = game.ends
      .filter((e) => e.end < end)
      .sort((a, b) => a.end - b.end);
    if (
      end === 1 ||
      (game.scoreboardAvailable &&
        prior.length === end - 1 &&
        prior.every((e, i) => e.end === i + 1))
    ) {
      const us = prior.reduce((sum, e) => sum + e.us, 0);
      const them = prior.reduce((sum, e) => sum + e.them, 0);
      metrics.unshift({
        label: "Score entering end",
        value: `${game.teamName} ${us} – ${them} ${game.opponent}`,
      });
    }
  }
  if (!shot || !game.advancedReady) return metrics;
  const record = game.advancedRecords?.find(
    (r) =>
      r.shotId === shot.id &&
      r.valid &&
      r.identity === difficultyIdentity(shot),
  );
  if (!record) return metrics;
  for (const key of [
    "intendedRelease",
    "observedWeight",
    "guardToClear",
    "contactPlan",
    "contactResult",
    "intendedRoll",
    "rollResult",
    "intendedTargets",
    "removedTargets",
    "tolerance",
    "toleranceResult",
  ]) {
    const value = record.values[key];
    if (typeof value === "number" || typeof value === "string") {
      metrics.push({
        label: catalogue[key].label,
        value: typeof value === "string" ? label(value) : String(value),
      });
    }
  }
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
