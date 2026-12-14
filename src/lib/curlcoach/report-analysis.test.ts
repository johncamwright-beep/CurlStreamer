import { expect, it } from "vitest";
import { gameShots, sampleEvent } from "./event";
import { reportAnalysis, withReportAnalysis } from "./report-analysis";
import { reportContent, reportSummaryCards } from "./report-content";
import { difficultyIdentity } from "./difficulty";
import type { ReportPacket } from "./reports";

it.each(["team", "coach"] as const)(
  "puts the complete %s event review before pooled season trends",
  (audience) => {
    const event = sampleEvent("shorty-example");
    event.startDate = "2026-11-20";
    event.games = event.games.slice(0, 2);
    for (const game of event.games) game.status = "completed";
    const prior = structuredClone(event);
    prior.id = "prior";
    prior.name = "Prior event";
    prior.startDate = "2026-11-01";
    prior.games = prior.games.slice(0, 1);
    prior.games[0].scheduledStart = prior.startDate;
    prior.games[0].state.events = prior.games[0].state.events.slice(0, 5);
    event.performanceHistory = [prior];
    const finding = (text: string) => ({ text, evidence: ["overall"] });
    const [view] = withReportAnalysis(
      {
        audience,
        eventName: event.name,
        generatedAt: "now",
        policy: "test",
        reports: [
          {
            key: audience,
            title: "Event report",
            evidence: [],
            limitations: [],
            narrative: {
              summary: finding("Event assessment."),
              strengths: [finding("Good guards.")],
              priorities: [
                {
                  text: "Guard weight improved across events.",
                  evidence: ["event-trend-shooting"],
                },
              ],
              practice: [finding("Practise draws.")],
              review: [finding("Good guards.")],
            },
          },
        ],
      },
      event,
    ).reports;
    const blocks = reportContent(view);
    const matrices = blocks.filter((b) => b.kind === "matrix");
    expect(matrices.map((m) => m.title)).toEqual([
      "Event Stats",
      "Trends over time (by event)",
    ]);
    expect(blocks.at(-2)).toBe(matrices[1]);
    expect(blocks.at(-1)).toMatchObject({
      headers: ["Focus", "Season notes"],
      rows: [["Where to improve", "Guard weight improved across events."]],
    });
    expect(
      blocks.some((b) => b.kind === "heading" && b.title === "Misses by game"),
    ).toBe(true);
    expect(
      blocks.some(
        (b) => b.kind === "heading" && b.title === "Player comparison",
      ),
    ).toBe(audience === "coach");
    expect(JSON.stringify(blocks).match(/Good guards\./g)).toHaveLength(1);
    expect(JSON.stringify(blocks)).toContain("Practise draws.");
    expect(reportSummaryCards(view).map((c) => c.label)).toEqual([
      "Shooting",
      "Difficulty-adjusted shooting",
      "Event difficulty",
      "Routine shooting",
    ]);
    const overall = matrices[1].groups[0].rows.find(
      (r) => r.label === "Overall",
    )!;
    expect(Number(overall.total.sample)).toBe(
      overall.cells.reduce((sum, c) => sum + Number(c.sample), 0),
    );
    expect(Number(overall.cells.at(-1)?.sample)).toBe(
      view.analysis!.overview[0].graded,
    );
    expect(matrices[1].columns.map((c) => c.name)).toEqual([
      prior.name,
      event.name,
    ]);
    expect(matrices[1].groups.length).toBeLessThan(matrices[0].groups.length);
    const firstEvent = {
      ...view,
      eventPerformance: {
        ...view.eventPerformance!,
        points: view.eventPerformance!.points.filter((p) => p.id === event.id),
      },
    };
    expect(
      reportContent(firstEvent).filter((b) => b.kind === "matrix"),
    ).toHaveLength(1);
  },
);

it("renders checkpoint notes without loaded matrices and serves legacy tabs on the same packet", () => {
  const finding = {
    text: "Your draws repeatedly overcurled.",
    evidence: ["event-1"],
  };
  const trend = { text: "Your guards improved.", evidence: ["events-1"] };
  const saved = {
    key: "player-1",
    title: "Lead",
    evidence: [],
    limitations: [],
    narrative: { eventStats: [finding], eventTrends: [trend] },
  };
  expect(
    reportContent(saved).map((b) => (b.kind === "text" ? b.value : b.kind)),
  ).toEqual(["heading", finding.text, "heading", trend.text]);
  const packet: ReportPacket = {
    audience: "players",
    eventName: "Qualifier",
    policy: "shot-tracker-event-v12",
    generatedAt: "now",
    reports: [saved],
  };
  const [view] = withReportAnalysis(packet, sampleEvent("practice")).reports;
  expect(view.narrative).toMatchObject({
    summary: finding,
    strengths: [],
    priorities: [],
    practice: [],
    review: [],
    acrossGames: [trend],
    eventStats: [finding],
    eventTrends: [trend],
  });
  expect(saved.narrative).not.toHaveProperty("summary");
});
it("uses scoped charting for performance, misses, technique, and linked notes", () => {
  const event = sampleEvent("shorty-example");
  event.games = event.games.slice(0, 2);
  const [first, second] = event.games;
  const sample = gameShots(first)[0];
  const shots = [
    {
      ...sample,
      playerId: "lead",
      type: "Draw",
      turn: "CW S",
      grade: 0,
      execution: "Xmiss",
      deficiency: "Light",
      line: "Wide",
      release: "Soft",
      technical: "Understep",
      flagged: true,
      excluded: null,
    },
    { ...sample, playerId: "lead", grade: 5, excluded: "Pick", flagged: false },
    {
      ...sample,
      playerId: "second",
      type: "Peel",
      turn: "CCW C IO",
      deficiency: "Overcurl",
      grade: 5,
      execution: "Make",
      flagged: true,
      flagAudience: "team",
      note: "Watch the hit as a team",
      excluded: null,
    },
  ] as const;
  first.state.events = shots.map((shot, index) => ({
    requestId: `request-${index}`,
    expectedRevision: index,
    revision: index + 1,
    shotId: `shot-${index}`,
    shot: { ...shot, id: `shot-${index}` },
    actor: "coach",
    at: "2026-10-10T12:00:00Z",
  }));
  second.state.events = [];
  first.analysisReady = true;
  first.analysisRecords = [
    {
      shotId: "shot-0",
      identity: difficultyIdentity(shots[0]),
      revision: 1,
      shotSubtype: null,
      intendedWeight: null,
      observedDestination: null,
      destinationAssessment: "not_assessed",
      resultAssessment: "assessed",
      resultObservations: ["light", "overswept"],
      observedMisses: ["overswept"],
      additionalTechnical: ["Understep", "Fishtail"],
      analysisStatus: "available",
    },
  ];
  first.reviewCorrections = [
    {
      shotId: "shot-0",
      note: "Review the wide release",
      video: {
        url: "https://www.youtube.com/watch?v=abcdefghijk",
        positionSeconds: 132,
        lookBackSeconds: 0,
      },
    },
  ];

  const player = reportAnalysis(event, "lead");
  expect(player.overview[0]).toMatchObject({ percent: 0, graded: 1, shots: 1 });
  expect(player.games.map((game) => game.percent)).toEqual([0, null]);
  expect(player.shotTypes.map((shot) => shot.label)).toEqual(["Draw"]);
  expect(player.turns.map((turn) => turn.label)).toEqual(["CW S"]);
  expect(player.misses).toMatchObject({ misses: 1, classified: 1 });
  expect(player.shotReview?.reasons).toMatchObject({
    tagged: 1,
    counts: { Light: 1, Overswept: 1 },
  });
  expect(player.technical[0]).toMatchObject({ field: "line", recorded: 1 });

  const packet = {
    audience: "players",
    reports: [{ playerId: "lead" }, { playerId: "second" }, {}],
  } as ReportPacket;
  const [lead, teammate, legacy] = withReportAnalysis(packet, event).reports;
  expect(lead.analysis).toEqual(player);
  expect(lead.missesByGame?.map((g) => g.shots.length)).toEqual([1, 0]);
  expect(lead.missesByGame?.[0].shots[0]).toMatchObject({
    type: "Draw",
    turn: "CW S",
    outcome: "Complete miss",
    technical: ["Wide", "Soft", "Understep", "Fishtail"],
    tags: ["Light", "Overswept"],
    flag: { url: "https://www.youtube.com/watch?v=abcdefghijk&t=132s" },
  });
  expect(lead.missesByGame?.[0].shots[0]).not.toHaveProperty("firstName");
  expect(teammate.missesByGame?.[0].shots).toEqual([
    expect.objectContaining({ type: "Peel", tags: ["Overcurl"] }),
  ]);
  expect(teammate.missesByGame?.[0].shots[0]).not.toHaveProperty("flag");
  expect(legacy.missesByGame).toBeUndefined();
  expect(lead.flags).toEqual([
    expect.objectContaining({
      note: "Review the wide release",
      url: "https://www.youtube.com/watch?v=abcdefghijk&t=132s",
    }),
  ]);
  expect(teammate.analysis?.overview[0].percent).toBe(100);
  expect(teammate.flags).toEqual([]);
  expect(lead.playerComparison).toBeUndefined();
  expect(legacy.analysis).toBeUndefined();
  const [team] = withReportAnalysis(
    { ...packet, audience: "team" },
    event,
  ).reports;
  expect(team.analysis?.overview[0].percent).toBe(50);
  expect(team.playerComparison).toBeUndefined();
  expect(team.missesByGame?.[0].shots).toHaveLength(2);
  expect(team.missesByGame?.[0].shots.map((s) => s.firstName)).toEqual([
    "Alex",
    "Blair",
  ]);
  const gameTable = (key: string, missesByGame: typeof lead.missesByGame) =>
    reportContent({
      key,
      title: key,
      missesByGame,
      evidence: [],
      limitations: [],
      narrative: { eventStats: [], eventTrends: [] },
    })
      .filter((b) => b.kind === "table")
      .find((b) => b.caption)!;
  const teamTable = gameTable("team", team.missesByGame);
  expect(teamTable.headers.slice(2, 5)).toEqual(["Player", "Shot", "Turn"]);
  expect(teamTable.rows.map((r) => r.slice(2, 5))).toEqual([
    ["Alex", "Draw", "CW"],
    ["Blair", "Peel", "CCW"],
  ]);
  const playerTable = gameTable("player-1", lead.missesByGame);
  expect(playerTable.headers).not.toContain("Player");
  expect(playerTable.rows[0].slice(2, 4)).toEqual(["Draw", "CW"]);
  expect(playerTable.rows[0].at(-1)).toBe("View flag");
  expect(playerTable.lastColumnLinks).toEqual([
    "https://www.youtube.com/watch?v=abcdefghijk&t=132s",
  ]);
  expect(
    gameTable("team", [
      {
        game: "Game 1",
        shots: [{ end: 1, rock: 2, type: "Draw", tags: ["Heavy"] }],
      },
    ]),
  ).toMatchObject({
    rows: [["1", "2", "—", "Draw", "—", "—", "Heavy", "—"]],
  });
  expect(
    team.missesByGame?.[0].shots.find((s) => s.type === "Draw"),
  ).not.toHaveProperty("flag");
  expect(
    team.missesByGame?.[0].shots.find((s) => s.type === "Peel"),
  ).toHaveProperty("flag");
  const [coach] = withReportAnalysis(
    { ...packet, audience: "coach", reports: [{}] as ReportPacket["reports"] },
    event,
  ).reports;
  expect(
    coach.playerComparison?.map((p) => [p.shooting, p.adjusted, p.graded]),
  ).toEqual([
    [0, null, 1],
    [100, null, 1],
  ]);
  expect(team.flags).toEqual([
    expect.objectContaining({
      note: "Watch the hit as a team",
      shooter: "Blair (Second)",
    }),
  ]);
  expect(coach.missesByGame?.[0].shots.filter((s) => s.flag)).toHaveLength(2);
  expect(packet.reports[0].analysis).toBeUndefined();
});
