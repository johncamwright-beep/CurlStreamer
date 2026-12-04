import type { CoachGame } from "./event";
import { analysisEventShots } from "./advanced-analysis";
import { playerPeriodStats } from "./event-performance";
import { reportFlags } from "./flagged-shots";
import { reportFlagSections } from "./report-flag-sections";
import { playerScorecardCards } from "./player-scorecard";
import { reportMatrix } from "./report-matrix";
import type { ReportLayout } from "./report-pdf";
import { reportPDFFilename } from "./report-filename";

export function gameReportBundle(
  game: CoachGame,
  eventName: string,
  org: string,
  finalScore?: { home: number; away: number } | null,
) {
  const event = {
    id: game.eventId,
    name: eventName,
    source: "streamer" as const,
    organizationId: org,
    games: [game],
  };
  const shots = analysisEventShots(event);
  const roster = new Map(
    [...(game.roster ?? []), ...(game.state.roster ?? [])].map((p) => [
      p.id,
      p.name,
    ]),
  );
  const played = new Set([
    ...shots.map((s) => s.playerId),
    ...(game.state.lineup ?? []),
  ]);
  for (const flag of game.standaloneReviews ?? []) {
    if (flag.audience === "player" && flag.playerId && flag.playerName) {
      played.add(flag.playerId);
      if (!roster.has(flag.playerId))
        roster.set(flag.playerId, flag.playerName);
    }
  }
  const date = game.scheduledStart
    ? new Intl.DateTimeFormat("en-CA", {
        dateStyle: "medium",
        timeZone: game.timezone ?? "America/Toronto",
      }).format(new Date(game.scheduledStart))
    : "";
  const matchup = game.teamName + " vs " + game.opponent;
  const subtitle = [matchup, eventName, game.label, date]
    .filter(Boolean)
    .join(" · ");
  function makeReport(
    key: string,
    title: string,
    flags: ReturnType<typeof reportFlags>,
    playerId?: string,
  ) {
    const selection = playerId
      ? shots.filter((s) => s.playerId === playerId)
      : shots;
    const stats = playerPeriodStats(selection);
    const ends = [...new Set(selection.map((s) => s.end))].sort(
      (a, b) => a - b,
    );
    const periods = ends.map((end) => ({
      key: "E" + end,
      name: "End " + end,
      stats: playerPeriodStats(selection.filter((s) => s.end === end)),
    }));
    const blocks: ReportLayout["blocks"] = [];
    if (periods.length) blocks.push(reportMatrix("Game stats", periods, stats));
    else
      blocks.push({
        kind: "text",
        value: "No shots charted.",
        size: 10,
        muted: false,
      });
    blocks.push(...reportFlagSections(flags));
    const cards = playerScorecardCards(
      { percent: stats.shooting.percent, playerStats: stats },
      [],
      "Game difficulty",
    );
    const layout: ReportLayout = {
      title,
      subtitle: finalScore
        ? subtitle + " · Final " + finalScore.home + "–" + finalScore.away
        : subtitle,
      documentTitle: matchup + " · " + title,
      header: "GAME PERFORMANCE REPORT",
      compact: true,
      cards,
      blocks,
    };
    return {
      key,
      title,
      flags,
      layout,
      filename: reportPDFFilename({ key, title }, matchup),
    };
  }
  const teamFlags = reportFlags(event, "team");
  const players = [...roster]
    .filter(([id]) => played.size === 0 || played.has(id))
    .map(([id, name]) =>
      makeReport(id, name, reportFlags(event, { playerId: id }), id),
    );
  const team = makeReport("team", "Team game report", teamFlags);
  return {
    matchup,
    players,
    team,
    hasData: shots.length > 0 || !!game.standaloneReviews?.length,
  };
}
export type GameReport = ReturnType<typeof gameReportBundle>["team"];
