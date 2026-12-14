vi.mock("./standalone-reviews", () => ({
  loadStandaloneReviews: async () => ({}),
}));
vi.mock("./curlcoach-video", () => ({ loadCoachBroadcastReviews: m.videos }));
vi.mock("./shot-review-corrections", () => ({
  loadReviewCorrections: async () => ({}),
}));
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  account: vi.fn(),
  auth: vi.fn(),
  settings: vi.fn(),
  events: vi.fn(),
  opponentSeasons: vi.fn(),
  seasons: vi.fn(),
  games: vi.fn(),
  rpc: vi.fn(),
  videos: vi.fn(),
}));
vi.mock("@/lib/curlcoach/production-access", () => ({
  requireCoachAccount: m.account,
}));
vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: async () => ({ auth: { getUser: m.auth } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc: m.rpc }),
}));
vi.mock("@/lib/providers/team-settings", () => ({
  readTeamSettings: m.settings,
}));
vi.mock("@/lib/team-hierarchy-service", () => ({
  listEvents: m.events,
  listOpponentSeasons: m.opponentSeasons,
  listSeasons: m.seasons,
  listTeamHierarchyGames: m.games,
}));
import { loadProductionStreamerEvent } from "./curlcoach-production-streamer";
import type { CoachAccount } from "@/lib/curlcoach/production-access";
const eid = "00000000-0000-4000-8000-000000000001",
  gid = "00000000-0000-4000-8000-000000000002";
const account = {
  userId: "coach",
  organizationId: "org",
  user: { id: "coach" },
} as CoachAccount;
beforeEach(() => {
  vi.clearAllMocks();
  m.opponentSeasons.mockResolvedValue({ ok: true, value: [] });
  m.videos.mockResolvedValue({});
  m.account.mockResolvedValue({
    userId: "coach",
    organizationId: "org",
    user: account.user,
  });
  m.auth.mockResolvedValue({ data: { user: { id: "coach" } }, error: null });
  m.settings.mockResolvedValue({
    settings: {
      roster: { lead: "Real Player", second: "", third: "", fourth: "" },
    },
  });
  m.seasons.mockResolvedValue({ ok: true, value: [] });
  m.events.mockResolvedValue({
    ok: true,
    value: [{ id: eid, name: "Our event" }],
  });
  m.games.mockResolvedValue({
    ok: true,
    value: [
      {
        id: gid,
        event_id: eid,
        game_number: 1,
        game_label: null,
        game_status: "completed",
        config: {
          eventName: "Our event",
          homeName: "Us",
          awayName: "Them",
          scheduledEnds: 8,
          initialHammer: "home",
        },
        completion_result: {
          ends: [{ end: 1, team: "away", points: 2, blank: false }],
        },
      },
    ],
  });
});
it("uses the route's request-local account without repeating authentication", async () => {
  await loadProductionStreamerEvent(eid, undefined, undefined, account);
  expect(m.account).not.toHaveBeenCalled();
  expect(m.auth).not.toHaveBeenCalled();
  expect(m.events).toHaveBeenCalledWith(account.user);
});
it("denies before reading shared games or roster", async () => {
  m.account.mockResolvedValue(null);
  await expect(loadProductionStreamerEvent()).rejects.toThrow("access");
  expect(m.games).not.toHaveBeenCalled();
  expect(m.videos).not.toHaveBeenCalled();
  expect(m.settings).not.toHaveBeenCalled();
});
it("links completed scoreboard and real roster without writing shared state", async () => {
  const result = await loadProductionStreamerEvent(eid);
  expect(result.event.games[0].ends).toEqual([
    { end: 1, us: 0, them: 2, hammer: true, hammerBefore: true },
  ]);
  expect(result.event.games[0].state.roster).toEqual([
    { id: expect.any(String), name: "Real Player", position: "Lead" },
  ]);
  expect(result.event.games[0].state.roster?.[0].id).not.toBe("lead");
  expect(m.rpc).not.toHaveBeenCalled();
});
it("refuses another event and supports eventless games", async () => {
  await expect(loadProductionStreamerEvent("another-event")).rejects.toThrow(
    "organization",
  );
  const rows = await m.games();
  const seasonId = "00000000-0000-4000-8000-000000000003";
  rows.value[0].event_id = null;
  rows.value[0].season_id = seasonId;
  m.games.mockResolvedValue(rows);
  m.seasons.mockResolvedValue({
    ok: true,
    value: [{ id: seasonId, name: "Season" }],
  });
  const result = await loadProductionStreamerEvent("standalone");
  expect(result.event.games[0].id).toBe(gid);
  expect(result.event.games[0].seasonId).toBe(seasonId);
  const season = await loadProductionStreamerEvent(
    undefined,
    undefined,
    seasonId,
  );
  expect(season.event.games.map((game) => game.id)).toEqual([gid]);
});

it("a shot save reads only the selected authorized game's scoreboard", async () => {
  const { value } = await m.games();
  const first = { ...value[0], game_status: "active", completion_result: null };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000009" };
  m.games.mockResolvedValue({ ok: true, value: [first, second] });
  m.rpc.mockResolvedValue({ data: [], error: null });
  const result = await loadProductionStreamerEvent(eid, gid);
  expect(m.videos).not.toHaveBeenCalled();
  expect(result.event.games.map((g) => g.id)).toEqual([gid]);
  expect(m.rpc).toHaveBeenCalledExactlyOnceWith("read_game_state", {
    p_game_id: gid,
  });
  m.rpc.mockClear();
  expect(
    (
      await loadProductionStreamerEvent(
        eid,
        "00000000-0000-4000-8000-000000000088",
      )
    ).event.games,
  ).toEqual([]);
  expect(m.rpc).not.toHaveBeenCalled();
});

it("opens the current tournament instead of an old empty event or distant upcoming game", async () => {
  const old = "00000000-0000-4000-8000-000000000099";
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-19T16:00:00Z"));
  try {
    m.events.mockResolvedValue({
      ok: true,
      value: [
        {
          id: old,
          name: "Old",
          start_date: "2026-01-01",
          end_date: "2026-01-02",
        },
        {
          id: eid,
          name: "Current",
          start_date: "2026-09-17",
          end_date: "2026-09-20",
          timezone: "America/Toronto",
        },
      ],
    });
    const result = await loadProductionStreamerEvent();
    expect(result.event.id).toBe(eid);
    const explicit = await loadProductionStreamerEvent(old);
    expect(explicit.event.id).toBe(old);
  } finally {
    vi.useRealTimers();
  }
});

it("season aggregation excludes other seasons, deleted games and unauthorized season IDs", async () => {
  const firstSeason = "00000000-0000-4000-8000-000000000050";
  const secondSeason = "00000000-0000-4000-8000-000000000051";
  const otherEvent = "00000000-0000-4000-8000-000000000052";
  m.seasons.mockResolvedValue({
    ok: true,
    value: [
      { id: firstSeason, name: "2026–27" },
      { id: secondSeason, name: "2025–26" },
    ],
  });
  m.events.mockResolvedValue({
    ok: true,
    value: [
      { id: eid, name: "Current", season_id: firstSeason },
      { id: otherEvent, name: "Past", season_id: secondSeason },
    ],
  });
  const { value } = await m.games();
  m.games.mockResolvedValue({
    ok: true,
    value: [
      { ...value[0], season_id: firstSeason },
      {
        ...value[0],
        id: otherEvent,
        event_id: otherEvent,
        season_id: secondSeason,
      },
      {
        ...value[0],
        id: "00000000-0000-4000-8000-000000000053",
        season_id: firstSeason,
        game_status: "deleted",
      },
      {
        ...value[0],
        id: "00000000-0000-4000-8000-000000000054",
        event_id: null,
        season_id: firstSeason,
      },
    ],
  });
  const result = await loadProductionStreamerEvent(
    undefined,
    undefined,
    firstSeason,
  );
  expect(result.event.seasonId).toBe(firstSeason);
  expect(result.event.games.map((g) => g.id)).toEqual([
    gid,
    "00000000-0000-4000-8000-000000000054",
  ]);
  expect(result.event.games[0].eventId).toBe(eid);
  expect(result.event.games[1].eventId).toBe("standalone");
  await expect(
    loadProductionStreamerEvent(
      undefined,
      undefined,
      "00000000-0000-4000-8000-000000000099",
    ),
  ).rejects.toThrow("Season unavailable");
});

it("loads timing only for authorized selected games", async () => {
  m.videos.mockResolvedValue({
    [gid]: {
      url: "https://youtu.be/abcdefghijk",
      startedAt: "2026-09-19T12:00:00Z",
    },
  });
  const result = await loadProductionStreamerEvent(eid);
  expect(m.videos).toHaveBeenCalledWith("org", [gid], "coach");
  expect(result.event.games[0].broadcastReview?.startedAt).toBe(
    "2026-09-19T12:00:00Z",
  );
});
it("keeps fallback game numbers within each event when season data replaces an event response", async () => {
  const season = "00000000-0000-4000-8000-000000000050";
  const other = "00000000-0000-4000-8000-000000000051";
  m.seasons.mockResolvedValue({
    ok: true,
    value: [{ id: season, name: "Season" }],
  });
  m.events.mockResolvedValue({
    ok: true,
    value: [
      { id: eid, name: "Event A", season_id: season },
      { id: other, name: "Event B", season_id: season },
    ],
  });
  const { value } = await m.games();
  const rows = [other, eid, other, eid].map((event_id, index) => ({
    ...value[0],
    id: `00000000-0000-4000-8000-${String(index + 100).padStart(12, "0")}`,
    event_id,
    season_id: season,
    game_number: null,
  }));
  m.games.mockResolvedValue({ ok: true, value: rows });
  const event = await loadProductionStreamerEvent(
    eid,
    undefined,
    undefined,
    account,
  );
  const combined = await loadProductionStreamerEvent(
    undefined,
    undefined,
    season,
    account,
  );
  expect(
    combined.event.games.filter((g) => g.eventId === eid).map((g) => g.label),
  ).toEqual(event.event.games.map((g) => g.label));
  expect(combined.event.games.map((g) => g.label)).toEqual([
    "Game 1",
    "Game 1",
    "Game 2",
    "Game 2",
  ]);
  const single = await loadProductionStreamerEvent(
    eid,
    rows[3].id,
    undefined,
    account,
    { includeGameRecording: true },
  );
  expect(single.event.games.map((g) => g.label)).toEqual(["Game 2"]);
  expect(m.videos).toHaveBeenLastCalledWith(
    account.organizationId,
    [rows[3].id],
    account.userId,
  );
  rows[1].game_label = "Semifinal";
  rows[3].game_number = 7;
  const labelled = await loadProductionStreamerEvent(
    undefined,
    undefined,
    season,
    account,
  );
  expect(labelled.event.games.map((g) => g.label)).toEqual([
    "Game 1",
    "Semifinal",
    "Game 2",
    "Game 7",
  ]);
});

it("bounds concurrent active-score reads while preserving game order", async () => {
  const { value } = await m.games();
  const active = Array.from({ length: 9 }, (_, index) => ({
    ...value[0],
    id: `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
    game_number: index + 1,
    game_status: "active",
    completion_result: null,
  }));
  m.games.mockResolvedValue({ ok: true, value: active });
  let inFlight = 0;
  let peak = 0;
  m.rpc.mockImplementation(async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 0));
    inFlight--;
    return { data: [], error: null };
  });
  const workspace = await loadProductionStreamerEvent(eid);
  expect(workspace.event.games.map((game) => game.id)).toEqual(
    active.map((game) => game.id),
  );
  expect(peak).toBe(4);
});

it("reads saved line scores when the scheduling list omits completion_result", async () => {
  const { value } = await m.games();
  const { completion_result: _omitted, ...row } = value[0];
  m.games.mockResolvedValue({ ok: true, value: [row] });
  m.rpc.mockImplementation(async (name) =>
    name === "read_game_state"
      ? { data: [{ outcome: "closed", state: null }], error: null }
      : {
          data: {
            result: {
              outcome: "home_win",
              ends: [
                { end: 1, team: "home", points: 2, blank: false },
                { end: 2, team: null, points: 0, blank: true },
                { end: 3, team: "away", points: 1, blank: false },
              ],
            },
          },
          error: null,
        },
  );
  const result = await loadProductionStreamerEvent(eid);
  expect(result.event.games[0].scoreboardAvailable).toBe(true);
  expect(result.event.games[0].ends).toEqual([
    { end: 1, us: 2, them: 0, hammer: false, hammerBefore: true },
    { end: 2, us: 0, them: 0, hammer: false, hammerBefore: false },
    { end: 3, us: 0, them: 1, hammer: true, hammerBefore: false },
  ]);
  expect(m.rpc).toHaveBeenCalledWith("read_game_completion_summary", {
    p_game_id: gid,
  });
});

it.each([null, { result: { outcome: "no_result", ends: [] } }])(
  "does not invent a score for a closed game without a result",
  async (completion) => {
    const { value } = await m.games();
    m.games.mockResolvedValue({
      ok: true,
      value: [{ ...value[0], completion_result: null }],
    });
    m.rpc.mockImplementation(async (name) => ({
      data:
        name === "read_game_state"
          ? [{ outcome: "closed", state: null }]
          : completion,
      error: null,
    }));
    const result = await loadProductionStreamerEvent(eid);
    expect(result.event.games[0].scoreboardAvailable).toBe(false);
    expect(result.event.games[0].ends).toEqual([]);
  },
);

it("uses only the opponent's matching seasonal level, never the event level", async () => {
  const season = "00000000-0000-4000-8000-000000000060";
  const opponent = "00000000-0000-4000-8000-000000000061";
  const otherSeason = "00000000-0000-4000-8000-000000000062";
  const rows = await m.games();
  rows.value[0].season_id = season;
  rows.value[0].opponent_id = opponent;
  m.games.mockResolvedValue(rows);
  m.events.mockResolvedValue({
    ok: true,
    value: [{ id: eid, name: "Men's event", level: "Men’s" }],
  });
  m.opponentSeasons.mockResolvedValue({
    ok: true,
    value: [
      {
        opponent_id: opponent,
        season_id: otherSeason,
        level: "U18",
        roster: {},
        revision: 1,
      },
      {
        opponent_id: opponent,
        season_id: season,
        level: "U20",
        roster: { lead: "Private name" },
        revision: 1,
      },
    ],
  });
  const result = await loadProductionStreamerEvent(eid);
  expect(result.event.games[0].competitionLevel).toBe("U20");
  expect(JSON.stringify(result)).not.toContain("Private name");
  m.opponentSeasons.mockResolvedValue({ ok: true, value: [] });
  expect(
    (await loadProductionStreamerEvent(eid)).event.games[0].competitionLevel,
  ).toBeNull();
});

it("removes a Streamer-deleted game from event data and direct game selection", async () => {
  const original = await m.games();
  m.games.mockResolvedValue({
    ok: true,
    value: original.value.map((g: object) => ({
      ...g,
      game_status: "deleted",
    })),
  });
  expect((await loadProductionStreamerEvent(eid)).event.games).toEqual([]);
  expect((await loadProductionStreamerEvent(eid, gid)).event.games).toEqual([]);
  // Restoring from Streamer trash makes the same private history available again.
  m.games.mockResolvedValue(original);
  expect(
    (await loadProductionStreamerEvent(eid)).event.games.map((g) => g.id),
  ).toEqual([gid]);
});

it("returns an empty standalone event after its last game is deleted", async () => {
  const original = await m.games();
  m.games.mockResolvedValue({
    ok: true,
    value: original.value.map((g: object) => ({
      ...g,
      event_id: null,
      game_status: "deleted",
    })),
  });
  const result = await loadProductionStreamerEvent("standalone");
  expect(result.event.id).toBe("standalone");
  expect(result.event.games).toEqual([]);
});

it("shot writes skip analytical reads but still enforce event and game membership", async () => {
  const { value } = await m.games();
  m.games.mockResolvedValue({
    ok: true,
    value: [{ ...value[0], game_status: "active", completion_result: null }],
  });
  const result = await loadProductionStreamerEvent(
    eid,
    gid,
    undefined,
    account,
    { details: false },
  );
  expect(result.event.games.map((g) => g.id)).toEqual([gid]);
  expect(m.events).toHaveBeenCalledWith(account.user);
  expect(m.games).toHaveBeenCalledWith(account.user);
  expect(m.seasons).not.toHaveBeenCalled();
  expect(m.opponentSeasons).not.toHaveBeenCalled();
  expect(m.videos).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
  expect(
    (
      await loadProductionStreamerEvent(
        eid,
        "00000000-0000-4000-8000-000000000099",
        undefined,
        account,
        { details: false },
      )
    ).event.games,
  ).toEqual([]);
  await expect(
    loadProductionStreamerEvent("foreign-event", gid, undefined, account, {
      details: false,
    }),
  ).rejects.toThrow("organization");
});

it("loads prior same-season report history in the existing authorized hierarchy read", async () => {
  const season = "00000000-0000-4000-8000-000000000010";
  const prior = "00000000-0000-4000-8000-000000000011";
  const future = "00000000-0000-4000-8000-000000000012";
  const other = "00000000-0000-4000-8000-000000000013";
  const base = (await m.games()).value[0];
  m.games.mockClear();
  m.events.mockResolvedValue({
    ok: true,
    value: [
      { id: eid, name: "Current", season_id: season, start_date: "2026-02-01" },
      { id: prior, name: "Prior", season_id: season, start_date: "2026-01-01" },
      {
        id: future,
        name: "Future",
        season_id: season,
        start_date: "2026-03-01",
      },
      {
        id: other,
        name: "Other season",
        season_id: null,
        start_date: "2026-01-01",
      },
    ],
  });
  m.games.mockResolvedValue({
    ok: true,
    value: [
      base,
      ...[prior, future, other].map((id) => ({ ...base, id, event_id: id })),
    ],
  });
  const result = await loadProductionStreamerEvent(
    eid,
    undefined,
    undefined,
    account,
    { includeHistory: true },
  );
  expect(result.event.games.map((g) => g.id)).toEqual([gid]);
  expect(result.event.performanceHistory?.map((e) => e.id)).toEqual([prior]);
  expect(m.games).toHaveBeenCalledTimes(1);
  expect(m.events).toHaveBeenCalledTimes(1);
  expect(m.videos.mock.calls[0][1]).toEqual([gid, prior]);
});

it("excludes unconfirmed playoff slots from event and season analytics", async () => {
  const rows = await m.games();
  rows.value.push({
    ...rows.value[0],
    id: "00000000-0000-4000-8000-000000000090",
    game_status: "active",
    completion_result: null,
    config: {
      ...rows.value[0].config,
      playoffRound: "Final",
      playoffConfirmed: false,
    },
  });
  const result = await loadProductionStreamerEvent(
    eid,
    undefined,
    undefined,
    account,
  );
  expect(result.event.games.map((game) => game.id)).toEqual([gid]);
});
