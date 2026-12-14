import { expect, it } from "vitest";
import { sampleEvent } from "./event";
import { gameReportBundle } from "./game-report";
import { difficultyIdentity } from "./difficulty";
import { reportAnalysis, withReportAnalysis } from "./report-analysis";
import { reportShotLabel } from "./report-shot-types";
import { reportEventPerformance } from "./event-performance";
import { reportMatrix } from "./report-matrix";
import { reportInputs, type ReportPacket } from "./reports";
import type { Shot } from "./model";

it("assigns each attempt to one shot row across games, event trends, misses and flags", () => {
  const event = sampleEvent("shorty-example");
  const game = event.games[0];
  event.games = [game];
  game.state.roster = [{ id: "player", name: "Sample lead", position: "Lead" }];
  const calls: [Shot["type"], string | null, number | null][] = [
    ["Hit & Roll", "hit_and_roll_away", 5],
    ["Hit & Roll", "hit_and_roll_under", 0],
    ["Hit & Roll", null, 4],
    ["Runback/Multiple", "in_off_double", 3],
    ["Hit & Roll", "hit_and_roll_away", 1],
    ["Peel", "double_peel", null],
  ];
  game.state.events = game.state.events.slice(0, calls.length);
  game.analysisReady = true;
  game.analysisRecords = game.state.events.map((e, i) => {
    const [type, shotSubtype, grade] = calls[i];
    Object.assign(e.shot!, {
      type,
      grade,
      end: i < 4 ? 1 : 2,
      playerId: "player",
      excluded: null,
      deficiency: "Light",
      execution: "Partial",
      flagged: true,
      flagAudience: "player",
    });
    return {
      shotId: e.shotId,
      identity: difficultyIdentity(e.shot!),
      revision: 1,
      shotSubtype,
      intendedWeight: null,
      observedDestination: null,
      resultObservations: null,
      destinationAssessment: "not_assessed",
      resultAssessment: "not_assessed",
      analysisStatus: "available",
    };
  });
  const labels = [
    "Hit & Roll - Away",
    "Hit & Roll - Under",
    "Hit & Roll",
    "Runback/Multiple - In-Off Double",
    "Peel - Double Peel",
  ];
  const reports = gameReportBundle(game, event.name, event.organizationId);
  for (const report of [
    reports.team,
    reports.players.find((r) => r.key === "player")!,
  ]) {
    const matrix = report.layout.blocks.find((b) => b.kind === "matrix")!;
    const rows = matrix.groups.find(
      (g) => g.title === "Shot performance",
    )!.rows;
    expect(rows.map((r) => r.label).sort()).toEqual([...labels].sort());
    expect(rows.find((r) => r.label === labels[0])).toMatchObject({
      total: { value: 60, sample: "2" },
      cells: [{ value: 100 }, { value: 20 }],
    });
    expect(rows.find((r) => r.label === labels[1])?.total).toEqual({
      value: 0,
      sample: "1",
    });
    expect(rows.find((r) => r.label === labels[2])?.total).toEqual({
      value: 80,
      sample: "1",
    });
    expect(rows.find((r) => r.label === labels[4])?.total.value).toBeNull();
  }
  const analysis = reportAnalysis(event, "player");
  const coachPeriod = reportInputs(event, "coach")[0].eventPerformance!
    .points[0];
  expect(coachPeriod.playerStats).toBeUndefined();
  expect(coachPeriod.byType[labels[0]]).toMatchObject({
    graded: 2,
    percent: 60,
  });
  expect(
    reportEventPerformance(event).points[0].byType["Hit & Roll"].graded,
  ).toBe(4);
  expect(
    analysis.misses.byShot.find((r) => r.label === labels[0])?.attempts,
  ).toBe(2);
  expect(analysis.shotReview?.missPatternsByShot[labels[2]].tagged).toBe(1);
  const report = withReportAnalysis(
    { audience: "players", reports: [{ playerId: "player" }] } as ReportPacket,
    event,
  ).reports[0];
  expect(report.missesByGame?.[0].shots.map((s) => s.type)).toContain(
    labels[3],
  );
  expect(report.flags?.[0].metrics).toContainEqual({
    label: "Shot",
    value: labels[0],
  });
  const prior = {
    ...event,
    id: "prior",
    startDate: "2026-10-01",
    games: [{ ...game, analysisReady: false }],
  };
  const performance = reportEventPerformance(
    { ...event, startDate: "2026-11-01", performanceHistory: [prior] },
    "player",
    true,
  );
  const trend = reportMatrix(
    "Trends over time (by event)",
    performance.points.map((p) => ({
      key: p.id,
      name: p.name,
      stats: p.playerStats!,
    })),
    performance.playerTrendTotal,
  );
  const trendRows = trend.groups.find(
    (g) => g.title === "Shot performance",
  )!.rows;
  expect(trendRows.find((r) => r.label === labels[0])?.cells).toEqual([
    { value: null },
    { value: 60, sample: "2" },
  ]);
  expect(trendRows.find((r) => r.label === labels[2])?.total.sample).toBe("5");
});

it("falls back to the parent for missing, unknown and incompatible subtypes", () => {
  for (const shotSubtype of [null, undefined, "obsolete", "in_off_double"]) {
    expect(reportShotLabel({ type: "Hit & Roll", shotSubtype })).toBe(
      "Hit & Roll",
    );
  }
  expect(
    reportShotLabel({ type: null, shotSubtype: "hit_and_roll_under" }),
  ).toBeNull();
});
