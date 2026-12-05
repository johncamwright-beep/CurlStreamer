import { expect, it } from "vitest";
import { sampleEvent } from "./event";
import { gameReportBundle, gameReportIndex } from "./game-report";
import { renderReportPDF } from "./report-pdf";
it("reports only the selected game's chart and keeps player and team flags with their timestamp and note", async () => {
  const event = sampleEvent("shorty-example"),
    game = event.games[0];
  const actor = game.state.events.find((e) => e.shot)?.shot;
  if (!actor) throw Error("missing fixture shot");
  game.state.roster = [
    { id: actor.playerId, name: "Test lead", position: "Lead" },
  ];
  const base = {
    selectedAt: "2026-12-01T12:00:00Z",
    shotContext: { end: 2, shot: 3 },
    videoReview: {
      url: "https://youtu.be/abcdefghijk",
      positionSeconds: 42,
      lookBackSeconds: 0,
      estimated: false,
    },
  };
  game.standaloneReviews = [
    {
      ...base,
      id: crypto.randomUUID(),
      playerId: actor.playerId,
      playerName: "Test lead",
      audience: "player",
      note: "Private release",
      flagDetails: { kind: "highlight" },
    },
    {
      ...base,
      id: crypto.randomUUID(),
      playerId: null,
      playerName: null,
      audience: "team",
      note: "Sweep call",
      flagDetails: { kind: "miss" },
    },
  ];
  const packet = gameReportBundle(game, event.name, event.organizationId, {
    home: 4,
    away: 3,
  });
  const player = packet.players.find((p) => p.key === actor.playerId)!;
  expect(player.flags.map((f) => f.note)).toContain("Private release");
  expect(player.flags.find((f) => f.note === "Private release")?.url).toBe(
    "https://www.youtube.com/watch?v=abcdefghijk&t=42s",
  );
  expect(packet.team.flags.map((f) => f.note)).toContain("Sweep call");
  expect(packet.team.flags.map((f) => f.note)).not.toContain("Private release");
  const matrix = player.layout.blocks.find((b) => b.kind === "matrix");
  expect(matrix?.title).toBe("Game stats");
  expect(player.layout.subtitle).toContain("Final 4–3");
  expect(
    player.layout.blocks.some(
      (b) => b.kind === "matrix" && b.title.includes("Trends"),
    ),
  ).toBe(false);
  const pdf = await renderReportPDF(player.layout);
  expect(pdf.output()).toContain(
    "/URI (https://www.youtube.com/watch?v=abcdefghijk&t=42s)",
  );
});

it("lists only games with charting or flags and only players with material to preview", () => {
  const game = sampleEvent("shorty-example").games[0];
  const empty = {
    ...game,
    id: "empty",
    state: { ...game.state, events: [] },
    standaloneReviews: [],
  };
  const flagged = {
    ...empty,
    id: "flagged",
    standaloneReviews: [
      {
        id: crypto.randomUUID(),
        audience: "player" as const,
        playerId: "sub",
        playerName: "Cameron",
        selectedAt: new Date().toISOString(),
        note: "Delivery",
      },
    ],
  };
  expect(gameReportIndex([empty, flagged])).toEqual([
    {
      id: "flagged",
      eventId: game.eventId,
      label: game.label,
      opponent: game.opponent,
      players: [{ id: "sub", name: "Cameron" }],
    },
  ]);
});
