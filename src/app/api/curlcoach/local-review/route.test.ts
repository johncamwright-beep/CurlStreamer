import { beforeEach, afterEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  account: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  rpc: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock("@/lib/curlcoach/access", () => ({
  labEnabled: () => false,
  sameOrigin: (r: Request) => r.headers.get("origin") === "http://localhost",
}));
vi.mock("@/lib/curlcoach/production-access", () => ({
  requireCoachAccount: m.account,
}));
vi.mock("@/lib/providers/curlcoach-store", () => ({
  loadCoachState: m.load,
  saveCoachState: m.save,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({
    rpc: m.rpc,
  }),
}));
vi.mock("@/lib/providers/team-settings", () => ({
  readTeamSettings: async () => ({ settings: {} }),
}));
vi.mock("@/lib/providers/player-contacts", () => ({ rosterPlayers: () => [] }));
import { GET, POST } from "./route";
import { newChartedShotId } from "@/lib/curlcoach/charted-shot-id";
const gameId = "00000000-0000-4000-8000-000000000001",
  shotId = "00000000-0000-4000-8000-000000000002";
const body = {
  shotId,
  expectedRevision: 1,
  review: {
    version: 1,
    id: "00000000-0000-4000-8000-000000000003",
    gameId,
    audience: "team",
    notes: "Review",
    selectedAt: "2026-11-09T20:00:10Z",
    capturedAt: "2026-11-09T20:01:00Z",
    timingEstimated: true,
  },
};
const request = (origin = "http://localhost") =>
  new Request("http://localhost/api/curlcoach/local-review", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockImplementation(async (name: string) =>
    name === "list_team_hierarchy_games" ? m.catalog() : { error: null },
  );
  m.catalog.mockResolvedValue({
    data: [{ id: gameId, event_id: null }],
    error: null,
  });
  vi.stubEnv("CURLCOACH_ENABLED", "true");
  m.account.mockResolvedValue({
    organizationId: "org",
    userId: "actor",
    user: { id: "actor" },
  });
  m.load.mockResolvedValue({
    revision: 1,
    status: "open",
    events: [{ shotId, shot: { playerId: "lead", grade: 3, note: "" } }],
    roster: [{ id: "lead", name: "Lead" }],
  });
});
afterEach(() => vi.unstubAllEnvs());
it("uses server-owned identity and an authorized game read before writing", async () => {
  expect((await POST(request())).status).toBe(200);
  expect(m.load).toHaveBeenCalledWith(
    { organizationId: "org", actorUserId: "actor", gameId },
    expect.anything(),
  );
  expect(m.save).toHaveBeenCalledWith(
    { organizationId: "org", actorUserId: "actor", gameId },
    expect.anything(),
    expect.objectContaining({
      shot: expect.objectContaining({
        playerId: "lead",
        grade: 3,
        flagAudience: "team",
      }),
    }),
  );
});
it("rejects cross-origin writes, unavailable accounts and game authorization failure", async () => {
  expect((await POST(request("https://other.test"))).status).toBe(403);
  expect(m.load).not.toHaveBeenCalled();
  m.account.mockResolvedValue(null);
  expect((await POST(request())).status).toBe(403);
  m.account.mockResolvedValue({
    organizationId: "org",
    userId: "actor",
    user: { id: "actor" },
  });
  m.load.mockRejectedValue(Error("private diagnostic"));
  const result = await GET(
    new Request(`http://localhost/api/curlcoach/local-review?game=${gameId}`),
  );
  expect(result.status).toBe(403);
  expect(await result.text()).not.toContain("private diagnostic");
  expect(m.catalog).not.toHaveBeenCalled();
  expect((await POST(request())).status).toBe(409);
  expect(m.save).not.toHaveBeenCalled();
});

it("saves standalone team flags without creating attempts and rejects unknown players", async () => {
  m.load.mockResolvedValue({
    revision: 0,
    status: "open",
    events: [],
    roster: [{ id: "lead", name: "Alex" }],
  });
  const req = (
    audience: string,
    playerId?: string,
    shotContext?: { end: number; shot: number },
  ) =>
    new Request("http://localhost/api/curlcoach/local-review", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...body,
        shotId: null,
        expectedRevision: 0,
        playerId,
        review: { ...body.review, audience, shotContext },
      }),
    });
  expect((await POST(req("team", undefined, { end: 4, shot: 7 }))).status).toBe(
    200,
  );
  expect(m.save).not.toHaveBeenCalled();
  expect(m.rpc).toHaveBeenCalledWith(
    "save_standalone_review",
    expect.objectContaining({
      p_actor: "actor",
      p_org: "org",
      p_game: gameId,
      p_player: null,
      p_selected: body.review.selectedAt,
      p_end: 4,
      p_shot: 7,
    }),
  );
  expect((await POST(req("team", undefined, { end: 0, shot: 7 }))).status).toBe(
    400,
  );
  expect((await POST(req("player", "lead", { end: 4, shot: 7 }))).status).toBe(
    200,
  );
  expect((await POST(req("player", "intruder"))).status).toBe(400);
  expect((await POST(req("player", "lead"))).status).toBe(200);
  expect(m.rpc).toHaveBeenLastCalledWith(
    "save_standalone_review",
    expect.objectContaining({ p_player: "lead", p_name: "Alex" }),
  );
  expect(m.rpc.mock.lastCall?.[1]).not.toHaveProperty("p_end");
});

const loadRequest = () =>
  new Request("http://localhost/api/curlcoach/local-review?game=" + gameId);

it("pins a flag saved before the shot and checks the existing shot's player on correction", async () => {
  const slot = { end: 2, shot: 5 };
  const draftId = await newChartedShotId(gameId, [], slot);
  const send = (chartedShotId: string, playerId = "lead") =>
    POST(
      new Request("http://localhost/api/curlcoach/local-review", {
        method: "POST",
        headers: { origin: "http://localhost" },
        body: JSON.stringify({
          ...body,
          shotId: null,
          playerId,
          chartedShotId,
          review: { ...body.review, audience: "player", shotContext: slot },
        }),
      }),
    );
  expect(
    (await send(await newChartedShotId(crypto.randomUUID(), [], slot))).status,
  ).toBe(409);
  expect(m.rpc).not.toHaveBeenCalled();
  const current = {
    shotId,
    shot: { playerId: "lead", end: 1, position: "Lead", stone: 1 },
  };
  m.load.mockResolvedValue({
    events: [current],
    roster: [{ id: "lead" }, { id: "other" }],
  });
  expect((await send(draftId)).status).toBe(200);
  expect(m.rpc).toHaveBeenLastCalledWith(
    "link_review_to_shot",
    expect.objectContaining({
      p_review: body.review.id,
      p_shot: draftId,
      p_player: "lead",
      p_game: gameId,
    }),
  );
  expect((await send(shotId, "other")).status).toBe(409);
  expect((await send(shotId)).status).toBe(200);
  expect(m.rpc).toHaveBeenLastCalledWith(
    "link_review_to_shot",
    expect.objectContaining({ p_shot: shotId }),
  );
  m.rpc
    .mockResolvedValueOnce({ error: null })
    .mockResolvedValueOnce({ error: { code: "unavailable" } });
  expect((await send(shotId)).status).toBe(409);
  expect((await send(shotId)).status).toBe(200);
  expect(m.save).not.toHaveBeenCalled();
});

it("returns the matching game event through the authorized team catalog", async () => {
  const res = await GET(loadRequest());
  expect(res.status).toBe(200);
  expect((await res.json()).eventId).toBe("standalone");
  expect(m.rpc).toHaveBeenCalledWith("list_team_hierarchy_games", {
    p_user_id: "actor",
  });
  m.catalog.mockResolvedValue({
    data: [
      { id: shotId, event_id: null },
      { id: gameId, event_id: shotId },
    ],
    error: null,
  });
  expect((await (await GET(loadRequest())).json()).eventId).toBe(shotId);
});

it("keeps the game scoped and makes a catalog outage retryable", async () => {
  m.catalog.mockResolvedValueOnce({
    data: [{ id: shotId, event_id: null }],
    error: null,
  });
  expect((await GET(loadRequest())).status).toBe(403);
  m.catalog.mockResolvedValueOnce({
    data: null,
    error: { code: "XX000", message: "private catalog diagnostic" },
  });
  const result = await GET(loadRequest());
  expect(result.status).toBe(503);
  expect((await result.json()).error).toContain("Reload shots");
});

it("saves the recording marker with the exact frame, falling back only for a pre-index database", async () => {
  const output = { videoId: "ABCDEFGHIJK", gaps: [[1000, 2000]] };
  const flagDetails = { kind: "miss", hasVideo: true, output };
  const input = () =>
    new Request("http://localhost/api/curlcoach/local-review", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        ...body,
        shotId: null,
        expectedRevision: 0,
        review: { ...body.review, flagDetails },
      }),
    });
  const attempts: unknown[] = [];
  m.rpc.mockImplementation(async (name: string, args: unknown) => {
    if (name === "list_team_hierarchy_games") return m.catalog();
    attempts.push(args);
    return attempts.length === 1
      ? { error: { code: "23514", message: "standalone_flag_details_check" } }
      : { error: null };
  });
  expect((await POST(input())).status).toBe(200);
  expect(attempts).toEqual([
    expect.objectContaining({
      p_request: body.review.id,
      p_selected: body.review.selectedAt,
      p_flag: flagDetails,
    }),
    expect.objectContaining({
      p_request: body.review.id,
      p_selected: body.review.selectedAt,
      p_flag: { kind: "miss", hasVideo: true },
    }),
  ]);
});
