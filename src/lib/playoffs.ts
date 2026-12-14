export const playoffRounds = [
  "Quarterfinal",
  "Semifinal",
  "Final",
  "Tiebreaker",
] as const;
export type PlayoffRound = (typeof playoffRounds)[number];
export type PlayoffConfig = {
  playoffRound?: PlayoffRound | null;
  playoffConfirmed?: boolean;
};
export function isConditionalPlayoff(config: PlayoffConfig) {
  return Boolean(config.playoffRound && !config.playoffConfirmed);
}
export function playoffTitle(config: PlayoffConfig) {
  return isConditionalPlayoff(config)
    ? `${config.playoffRound} — If Qualified`
    : null;
}
