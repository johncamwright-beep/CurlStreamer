import type { CoachGame } from "./event";
import { currentShots } from "./model";
import { analysisEventShots } from "./advanced-analysis";
import { playerPeriodStats } from "./event-performance";
import { reportFlags } from "./flagged-shots";
import { reportFlagSections } from "./report-flag-sections";
import { playerScorecardCards } from "./player-scorecard";
import { reportMatrix } from "./report-matrix";
import type { ReportLayout } from "./report-pdf";
import { reportPDFFilename } from "./report-filename";

export type GameReportItem = {
  id: string;
  eventId: string;
  label: string;
  opponent: string;
  players: { id: string; name: string }[];
};

function reportRoster(game: CoachGame, ids: string[], includeLineup = false) {
  const names = new Map(
    [...(game.roster ?? []), ...(game.state.roster ?? [])].map((p) => [
      p.id,
      p.name,
    ]),
  );
  const played = new Set(
    includeLineup ? [...ids, ...(game.state.lineup ?? [])] : ids,
  );
  for (const flag of game.standaloneReviews ?? []) {
    if (flag.audience === "player" && flag.playerId && flag.playerName) {
      played.add(flag.playerId);
      if (!names.has(flag.playerId)) names.set(flag.playerId, flag.playerName);
    }
  }
  return [...names].filter(
    ([id]) => played.has(id) || (includeLineup && played.size === 0),
  );
}

export function gameReportIndex(games: CoachGame[]): GameReportItem[] {
  return games.flatMap((game) => {
    const shots = currentShots(game.state.events);
    if (!shots.length && !game.standaloneReviews?.length) return [];
    return [
      {
        id: game.id,
        eventId: game.eventId,
        label: game.label,
        opponent: game.opponent,
        players: reportRoster(
          game,
          shots.map((s) => s.playerId),
        ).map(([id, name]) => ({ id, name })),
      },
    ];
  });
}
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
  const players = reportRoster(
    game,
    shots.map((s) => s.playerId),
    true,
  ).map(([id, name]) =>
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
