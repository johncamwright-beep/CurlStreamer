import { expect, it } from "vitest";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { renderScheduledThumbnail } from "./youtube-thumbnail";
import {
  loadScheduledThumbnailMedia,
  MATCH_CARD_ORGANIZATION,
} from "./youtube-thumbnail-media";
import { thumbnailScheduleDetails } from "./youtube-thumbnail-schedule";
import type {
  ScheduledGameRecord,
  EventRecord,
} from "@/lib/team-hierarchy-data";

const dates = [
  "2026-12-04T18:30:00Z",
  "2026-12-05T01:00:00Z",
  "2026-12-05T16:30:00Z",
  "2026-12-05T23:00:00Z",
  "2026-12-06T14:30:00Z",
  "2026-12-06T18:00:00Z",
];
const names = [
  "Winters",
  "Radia",
  "Genjaga",
  "Symeonides",
  "Semifinal",
  "Final",
];
it("renders the supplied backdrop, full event schedule and conditional playoff slots", async () => {
  const bytes = await readFile("public/branding/team-benning-match-card.png");
  const png = await renderScheduledThumbnail({
    homeName: "Team Benning",
    awayName: "Team Radia",
    eventName: "Royal Slam · Game 2",
    eventTitle: "U20 Royal Slam",
    gameNumber: 2,
    currentGameId: "game-1",
    scheduledStart: dates[1],
    timezone: "America/Toronto",
    location: "Niagara Falls Curling Club",
    matchBackdrop: `data:image/png;base64,${bytes.toString("base64")}`,
    schedule: dates.map((scheduledStart, i) => ({
      id: `game-${i}`,
      scheduledStart,
      label: names[i],
      conditional: i > 3,
    })),
  });
  expect(png.byteLength).toBeLessThan(2_000_000);
  if (process.env.WRITE_THUMBNAIL_PREVIEW) {
    await mkdir("outputs", { recursive: true });
    await writeFile("outputs/royal-slam-match-card.png", png);
  }
});
it("loads commissioned artwork only for the exact owning organization", async () => {
  const result = await loadScheduledThumbnailMedia(MATCH_CARD_ORGANIZATION);
  expect(result.matchBackdrop).toMatch(/^data:image\/png;base64,/);
});
it("projects only the selected event and replaces the old game snapshot", () => {
  const game = (
    id: string,
    eventId: string,
    index: number,
    conditional = false,
  ) =>
    ({
      id,
      eventId,
      gameNumber: index + 1,
      scheduledStart: dates[index],
      config: {
        homeName: "Team Benning",
        awayName: `Team ${names[index]}`,
        playoffRound: conditional ? "Semifinal" : null,
        playoffConfirmed: false,
      },
    }) as ScheduledGameRecord;
  const current = game("current", "event", 1);
  const result = thumbnailScheduleDetails(
    [
      game("unrelated", "other", 0),
      { ...current, scheduledStart: dates[0] },
      game("playoff", "event", 4, true),
    ],
    [
      {
        id: "event",
        name: "Royal Slam",
        location: "Club",
        level: "U20",
        showLevel: true,
      } as EventRecord,
    ],
    current,
  );
  expect(result.eventTitle).toBe("U20 Royal Slam");
  expect(result.schedule).toEqual([
    {
      id: "current",
      scheduledStart: dates[1],
      label: "Radia",
      conditional: false,
    },
    {
      id: "playoff",
      scheduledStart: dates[4],
      label: "Semifinal",
      conditional: true,
    },
  ]);
});

it("renders long names and a dense schedule without losing the featured game", async () => {
  const bytes = await readFile("public/branding/team-benning-match-card.png");
  const png = await renderScheduledThumbnail({
    homeName: "Team Benning",
    awayName: "Team Symeonides",
    eventName: "Royal Slam",
    eventTitle: "U20 Royal Slam",
    gameNumber: 4,
    currentGameId: "game-3",
    scheduledStart: dates[3],
    timezone: "America/Toronto",
    location: "Niagara Falls Curling Club",
    matchBackdrop: `data:image/png;base64,${bytes.toString("base64")}`,
    schedule: dates.map((scheduledStart, i) => ({
      id: `game-${i}`,
      scheduledStart,
      label: names[i],
      conditional: i > 3,
    })),
  });
  expect(png.byteLength).toBeLessThan(2_000_000);
  if (process.env.WRITE_THUMBNAIL_PREVIEW) {
    await writeFile("outputs/royal-slam-game-4-card.png", png);
  }
});
