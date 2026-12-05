import { reportFlagSections } from "./report-flag-sections";
import { expect, it } from "vitest";
import {
  parseReviewTime,
  playerReportFlags,
  withReportFlags,
} from "./flagged-shots";
import { gameShots, sampleEvent } from "./event";
import { withRecordedReviewTime } from "./review";
import type { ReportPacket } from "./reports";
import { rockNumber } from "./lineup";
import { newChartedShotId } from "./charted-shot-id";
import { difficultyIdentity } from "./difficulty";

it("acquires the same pending shot ID across refreshes and a fresh ID when a removed rock is recharted", async () => {
  const game = sampleEvent("shorty-example").games[0];
  const event = game.state.events.find((e) => e.shot)!;
  const slot = { end: event.shot!.end, shot: rockNumber(event.shot!) };
  const id = await newChartedShotId(game.id, [], slot);
  const unrelated = { ...event, shot: { ...event.shot!, end: slot.end + 1 } };
  expect(await newChartedShotId(game.id, [unrelated], slot)).toBe(id);
  const charted = { ...event, shotId: id };
  expect(
    await newChartedShotId(
      game.id,
      [charted, { ...charted, shot: null }],
      slot,
    ),
  ).not.toBe(id);
});

it("shows the same recorded details for a linked player miss and a team highlight without copying private chart notes", () => {
  const event = sampleEvent("shorty-example");
  const game = event.games[0];
  event.games = [game];
  const shot = {
    ...gameShots(game)[0],
    end: 3,
    type: "Draw" as const,
    grade: 0,
    deficiency: "Heavy" as const,
    line: "Tight" as const,
    note: "Private chart note",
  };
  game.state.events = [
    {
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      revision: 1,
      shotId: shot.id,
      shot,
      actor: "coach",
      at: "2026-12-04T15:00:00Z",
    },
  ];
  game.scoreboardAvailable = true;
  game.ends = [
    { end: 1, us: 0, them: 2, hammer: null },
    { end: 2, us: 1, them: 0, hammer: null },
    { end: 3, us: 3, them: 0, hammer: null },
  ];
  game.advancedReady = true;
  game.advancedRecords = [
    {
      shotId: shot.id,
      identity: difficultyIdentity(shot),
      revision: 1,
      valid: true,
      needsReview: false,
      assessments: {},
      values: { removedTargets: 0 },
    },
  ];
  const base = {
    id: crypto.randomUUID(),
    playerId: shot.playerId,
    playerName: "Sample player",
    audience: "player" as const,
    flagDetails: { kind: "miss" as const },
    note: "Hold the line through release.",
    selectedAt: "2026-12-04T15:00:00Z",
  };
  game.standaloneReviews = [
    base,
    {
      ...base,
      id: crypto.randomUUID(),
      playerId: null,
      playerName: null,
      audience: "team",
      flagDetails: { kind: "highlight", positiveFeedback: ["team_good_sweep"] },
      shotContext: { end: 3, shot: rockNumber(shot) },
    },
  ];
  const playerFlag = () =>
    playerReportFlags(event, shot.playerId).find((f) => f.shotId === base.id)!;
  expect(playerFlag()).toMatchObject({
    unlinkedReview: { playerId: shot.playerId },
    end: null,
    metrics: [],
  });
  game.standaloneReviews[0].linkedShotId = shot.id;
  const linked = playerFlag();
  expect(linked).toMatchObject({
    end: 3,
    stone: rockNumber(shot),
    note: base.note,
  });
  expect(linked.unlinkedReview).toBeUndefined();
  expect(linked.metrics).toEqual(
    expect.arrayContaining([
      {
        label: "Score entering end",
        value: `${game.teamName} 1 – 2 ${game.opponent}`,
      },
      { label: "Shot", value: "Draw" },
      { label: "Grade", value: "0/5" },
      { label: "Line", value: "Tight" },
      { label: "Miss reasons", value: "Heavy" },
      { label: "Target stones removed", value: "0" },
    ]),
  );
  const team = withReportFlags(
    { audience: "team", reports: [{}] } as ReportPacket,
    event,
  ).reports[0].flags!;
  expect(
    team.find((f) => f.shotId === game.standaloneReviews![1].id)?.metrics,
  ).toEqual(linked.metrics);
  expect(JSON.stringify(team)).not.toContain(shot.note);
  game.ends.shift();
  expect(
    playerFlag().metrics?.some((m) => m.label === "Score entering end"),
  ).toBe(false);
});

it("routes standalone reviews without adding any scored attempts", () => {
  const event = sampleEvent("shorty-example");
  event.games = [event.games[0]];
  const game = event.games[0];
  game.state.events = [];
  game.broadcastReview = {
    url: "https://www.youtube.com/watch?v=abcdefghijk",
    startedAt: "2026-11-10T15:00:00Z",
  };
  const base = {
    id: crypto.randomUUID(),
    playerId: null,
    playerName: null,
    note: "Sweep discussion",
    selectedAt: "2026-11-10T15:00:30Z",
  };
  game.standaloneReviews = [
    { ...base, audience: "team" },
    {
      ...base,
      id: crypto.randomUUID(),
      audience: "player",
      playerId: "lead",
      playerName: "Alex",
    },
  ];
  expect(gameShots(game)).toEqual([]);
  expect(playerReportFlags(event, "lead")).toHaveLength(1);
  expect(playerReportFlags(event, "other")).toEqual([]);
  const packet = { audience: "team", reports: [{}] } as ReportPacket;
  expect(withReportFlags(packet, event).reports[0].flags).toEqual([
    expect.objectContaining({
      end: null,
      stone: null,
      note: "Sweep discussion",
      url: "https://www.youtube.com/watch?v=abcdefghijk&t=23s",
      estimated: true,
    }),
  ]);

  game.standaloneReviews[0] = {
    ...game.standaloneReviews[0],
    note: "Start at the release",
    videoReview: {
      url: "https://youtu.be/abcdefghijk",
      positionSeconds: 42,
      lookBackSeconds: 0,
    },
  };
  game.broadcastReview = {
    url: "https://youtu.be/SecondVideo",
    startedAt: "2026-11-10T15:00:00Z",
  };
  expect(withReportFlags(packet, event).reports[0].flags).toEqual([
    expect.objectContaining({
      note: "Start at the release",
      url: "https://www.youtube.com/watch?v=abcdefghijk&t=42s",
      estimated: false,
    }),
  ]);
  expect(gameShots(game)).toEqual([]);
});

it("parses exact video times without applying look-back twice", () => {
  expect(parseReviewTime("2:12")).toBe(132);
  expect(parseReviewTime("1:02:12")).toBe(3732);
  expect(parseReviewTime("0:00")).toBe(0);
  for (const invalid of [
    "2:99",
    "1:60:00",
    "-1:00",
    "2.12",
    "999:00:00",
    "2:1",
    "",
  ])
    expect(parseReviewTime(invalid)).toBeNull();
});
it("restores legacy review save time as approximate without altering the saved events", () => {
  const game = sampleEvent("shorty-example").games[0];
  const shot = gameShots(game)[0];
  const events = [
    {
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      revision: 1,
      shotId: shot.id,
      shot: {
        ...shot,
        flagged: undefined,
        flaggedAt: undefined,
        review: "Player" as const,
      },
      actor: "coach",
      at: "2026-10-10T12:00:00Z",
    },
  ];
  const derived = withRecordedReviewTime(
    { ...shot, flagged: undefined, flaggedAt: undefined, review: "Player" },
    events,
  );
  expect(derived.flaggedAt).toBe(events[0].at);
  expect(derived.videoReview?.estimated).toBe(true);
  expect(events[0].shot.flaggedAt).toBeUndefined();
  expect(
    withRecordedReviewTime(
      { ...shot, flagged: false, flaggedAt: undefined },
      events,
    ).flaggedAt,
  ).toBeUndefined();
});
it("overrides timing and notes for only the matching player's flag, including closed games", () => {
  const event = sampleEvent("shorty-example");
  event.games = [event.games[0]];
  const game = event.games[0],
    shot = gameShots(game)[0];
  game.state.events = [
    {
      requestId: crypto.randomUUID(),
      expectedRevision: 0,
      revision: 1,
      shotId: shot.id,
      shot: { ...shot, flagged: true },
      actor: "coach",
      at: "2026-10-10T12:00:00Z",
    },
  ];
  game.state.status = "closed";
  const original = JSON.stringify(game.state);
  game.reviewCorrections = [
    {
      shotId: shot.id,
      note: "Watch the release",
      video: {
        url: "https://www.youtube.com/watch?v=abcdefghijk",
        positionSeconds: 132,
        lookBackSeconds: 0,
      },
    },
  ];
  const flags = playerReportFlags(event, shot.playerId);
  expect(flags[0]).toMatchObject({
    note: "Watch the release",
    url: "https://www.youtube.com/watch?v=abcdefghijk&t=132s",
    estimated: false,
  });
  expect(playerReportFlags(event, "another-player")).toEqual([]);
  expect(JSON.stringify(game.state)).toBe(original);
  const packet = {
    audience: "players",
    reports: [{ playerId: shot.playerId }, { playerId: "another-player" }],
  } as ReportPacket;
  expect(
    withReportFlags(packet, event).reports.map((r) => r.flags?.length),
  ).toEqual([1, 0]);
  expect(
    withReportFlags({ ...packet, audience: "team" }, event).reports[0].flags,
  ).toBeUndefined();
});

it("keeps legacy, miss and highlight notes in their own report sections and audiences", () => {
  const event = sampleEvent("shorty-example");
  const game = event.games[0];
  event.games = [game];
  game.state.events = [];
  game.broadcastReview = {
    url: "https://youtu.be/abcdefghijk",
    startedAt: "2026-11-10T15:00:00Z",
  };
  const base = {
    playerId: null,
    playerName: null,
    selectedAt: "2026-11-10T15:00:30Z",
    audience: "team" as const,
  };
  game.standaloneReviews = [
    { ...base, id: crypto.randomUUID(), note: "Legacy" },
    {
      ...base,
      id: crypto.randomUUID(),
      flagDetails: { kind: "miss" },
      note: "Overcurled",
    },
    {
      ...base,
      id: crypto.randomUUID(),
      flagDetails: { kind: "highlight", positiveFeedback: ["team_good_sweep"] },
      note: "Great sweeping",
    },
    {
      ...base,
      id: crypto.randomUUID(),
      audience: "player",
      playerId: "alex",
      playerName: "Alex",
      flagDetails: { kind: "highlight", hasVideo: false },
      note: "Great release",
    },
  ];
  const team = withReportFlags(
    { audience: "team", reports: [{}] } as ReportPacket,
    event,
  ).reports[0].flags;
  const blocks = reportFlagSections(team);
  expect(
    blocks.map((b) =>
      b.kind === "heading" ? b.title : b.kind === "flag" ? b.flag.note : null,
    ),
  ).toEqual([
    "Flagged shots",
    "Legacy",
    "Flagged misses",
    "Overcurled",
    "Highlights",
    "Great sweeping",
  ]);
  expect(blocks.at(-1)).toMatchObject({
    kind: "flag",
    flag: {
      metrics: expect.arrayContaining([
        {
          label: "Positive feedback",
          value: expect.stringContaining("Good sweep"),
        },
      ]),
      url: expect.stringContaining("t=23s"),
    },
  });
  expect(reportFlagSections(playerReportFlags(event, "alex"))).toMatchObject([
    { title: "Highlights" },
    { flag: { note: "Great release", url: null } },
  ]);
});
