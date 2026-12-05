import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sampleEvent } from "@/lib/curlcoach/event";
import type { CoachAccount } from "@/lib/curlcoach/production-access";
const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  source: vi.fn(),
  load: vi.fn(),
  generate: vi.fn(),
  events: vi.fn(),
  games: vi.fn(),
}));
vi.mock("@/lib/team-hierarchy-service", () => ({
  listEvents: m.events,
  listTeamHierarchyGames: m.games,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc: m.rpc }),
}));
vi.mock("./curlcoach-production-streamer", () => ({
  loadProductionStreamerEvent: m.source,
}));
vi.mock("./curlcoach-store", () => ({
  loadCoachState: m.load,
  loadCoachStates: async (_org: string, _actor: string, states: unknown[]) =>
    Promise.all(states.map((state) => m.load({}, state))),
}));
vi.mock("./shot-tracker-ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./shot-tracker-ai")>()),
  reportAIConfig: () => ({ model: "test" }),
  generateShotTrackerNarrative: m.generate,
}));
import {
  generateEventReports,
  getEventReports,
  listReportEvents,
  reportFingerprint,
  resolveReportPlayerIds,
} from "./shot-tracker-reports";
import {
  reportInputs,
  reportPlayers,
  type ReportPacket,
} from "@/lib/curlcoach/reports";
const account = { userId: "coach-one", organizationId: "org" } as CoachAccount;
it("recovers legacy report identities only from an unchanged source and exact title", () => {
  const e = sampleEvent("shorty-example");
  const packet: ReportPacket = {
    audience: "players",
    eventName: e.name,
    generatedAt: "2026-10-06",
    policy: "legacy",
    reports: reportInputs(e, "players").map((input) => ({
      ...input,
      narrative: {
        summary: { text: "Summary", evidence: ["overall"] },
        strengths: [],
        priorities: [],
        practice: [],
        review: [],
      },
    })),
  };
  expect(resolveReportPlayerIds(packet, e, false)).toBe(packet);
  const enriched = resolveReportPlayerIds(packet, e, true);
  expect(enriched.reports.map((r) => r.playerId)).toEqual(
    reportPlayers(e).map((p) => p.id),
  );
  const changed = structuredClone(packet);
  changed.reports[0].title = "Different person";
  expect(
    resolveReportPlayerIds(changed, e, true).reports[0].playerId,
  ).toBeUndefined();
});
function event() {
  const e = sampleEvent("shorty-example");
  e.organizationId = "org";
  e.games.forEach((g) => (g.status = "completed"));
  return e;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SHOT_TRACKER_AI_MODEL", "test");
  m.load.mockImplementation((_s, initial) => initial);
  m.rpc.mockImplementation(async (name) => ({
    error: null,
    data: [
      "claim_shot_tracker_report_step",
      "claim_shot_tracker_report_edition",
    ].includes(name)
      ? { status: "claimed" }
      : true,
  }));
  m.generate.mockResolvedValue({
    summary: { text: "Our team works together.", evidence: ["overall"] },
    strengths: [],
    priorities: [],
    practice: [],
    review: [],
  });
});
afterEach(() => vi.unstubAllEnvs());
it("lists completed and unfinished events without generating or exposing report packets", async () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const other = "00000000-0000-4000-8000-000000000002";
  m.events.mockResolvedValue({
    ok: true,
    value: [
      { id, name: "Finished", start_date: "2026-10-01" },
      { id: other, name: "Upcoming", start_date: "2026-11-01" },
    ],
  });
  m.games.mockResolvedValue({
    ok: true,
    value: [
      { id: crypto.randomUUID(), event_id: id, game_status: "completed" },
      { id: crypto.randomUUID(), event_id: id, game_status: "deleted" },
      { id: crypto.randomUUID(), event_id: other, game_status: "scheduled" },
    ],
  });
  m.rpc.mockImplementation(async (_name, args) => ({
    error: null,
    data:
      args.p_event === id
        ? [
            {
              status: "ready",
              updated_at: new Date().toISOString(),
              audience: "players",
              packet: {
                reports: [
                  {
                    key: "player-1",
                    title: "Alex Greenwood",
                    narrative: "private content",
                  },
                ],
              },
            },
          ]
        : [],
  }));
  const result = await listReportEvents(account);
  expect(result.map((e) => [e.name, e.complete, e.saved])).toEqual([
    ["Upcoming", false, 0],
    ["Finished", true, 1],
  ]);
  expect(result[1].players).toEqual([
    { key: "player-1", name: "Alex Greenwood" },
  ]);
  expect(JSON.stringify(result)).not.toContain("private");
  expect(m.generate).not.toHaveBeenCalled();
  for (const [name, args] of m.rpc.mock.calls) {
    expect(name).toBe("read_shot_tracker_reports");
    expect(args).toMatchObject({
      p_actor: account.userId,
      p_org: account.organizationId,
    });
  }
});
it("reuses only completed views for the same coach and event after fresh authorization", async () => {
  const e = event();
  e.games = [];
  m.source.mockResolvedValue({ event: e });
  let revision = "2026-11-30T10:00:00Z";
  const stored = () =>
    (["coach", "team", "players"] as const).map((audience) => ({
      audience,
      status: "ready",
      updated_at: revision,
      fingerprint: "old",
      packet: { audience, reports: [], policy: "old" },
    }));
  const allowance = {
    seasonStart: "2026-09-01",
    limit: 20,
    reserved: true,
    owned: true,
    completed: ["coach", "team", "players"],
    used: 1,
  };
  m.rpc.mockImplementation(async (name) => ({
    data: name === "read_shot_tracker_reports" ? stored() : allowance,
    error: null,
  }));
  await getEventReports(account, e.id);
  await getEventReports(account, e.id);
  expect(m.source).toHaveBeenCalledTimes(1);
  expect(
    m.rpc.mock.calls.filter(([name]) => name === "read_shot_tracker_reports"),
  ).toHaveLength(2);
  await getEventReports({ ...account, userId: "another-coach" }, e.id);
  expect(m.source).toHaveBeenCalledTimes(2);
  revision = "2026-11-30T10:01:00Z";
  await getEventReports(account, e.id);
  expect(m.source).toHaveBeenCalledTimes(3);
  m.rpc.mockResolvedValue({ data: null, error: "private access denied" });
  await expect(getEventReports(account, e.id)).rejects.toThrow(
    "Private report storage unavailable",
  );
});
it("invalidates cached evidence when scores, roster, status or grades change", () => {
  const e = event(),
    hash = reportFingerprint(e, "team");
  for (const mutate of [
    (x: typeof e) => x.games[0].ends[0].us++,
    (x: typeof e) => (x.games[0].state.events[0].shot!.grade = 0),
    (x: typeof e) => (x.games[0].status = "active"),
    (x: typeof e) =>
      (x.games[0].state.roster = [{ id: "changed", name: "Changed" }]),
  ]) {
    const changed = structuredClone(e);
    mutate(changed);
    expect(reportFingerprint(changed, "team")).not.toBe(hash);
  }
  expect(reportFingerprint(e, "coach")).not.toBe(hash);
});
it("returns cached versions without a provider request", async () => {
  m.rpc.mockResolvedValue({
    error: null,
    data: { status: "ready", packet: { reports: [] } },
  });
  expect(await generateEventReports(account, event(), "team")).toEqual({
    reports: [],
  });
  expect(m.generate).not.toHaveBeenCalled();
});
it.each(["locked", "season_limit"])(
  "rejects %s before making any provider call",
  async (status) => {
    m.rpc.mockResolvedValue({ error: null, data: { status } });
    await expect(
      generateEventReports(account, event(), "team"),
    ).rejects.toMatchObject({ status: 429 });
    expect(m.generate).not.toHaveBeenCalled();
  },
);
it("passes the actor scope into storage and rejects duplicate claims", async () => {
  m.rpc.mockResolvedValue({ error: null, data: { status: "processing" } });
  await expect(
    generateEventReports(account, event(), "team"),
  ).rejects.toMatchObject({ status: 429 });
  expect(m.rpc.mock.calls[0][1]).toMatchObject({
    p_actor: "coach-one",
    p_org: "org",
    p_audience: "team",
  });
  expect(m.generate).not.toHaveBeenCalled();
});
it("never saves a report against changed source data", async () => {
  const e = event();
  const changed = structuredClone(e);
  changed.games[0].ends[0].us++;
  m.source.mockResolvedValue({ event: changed });
  await expect(generateEventReports(account, e, "team")).rejects.toMatchObject({
    status: 409,
  });
  expect(m.rpc.mock.calls.at(-1)?.[1].p_packet).toBeNull();
});
it("saves complete team-only evidence and makes separate calls for each player", async () => {
  const e = event();
  m.source.mockImplementation(async () => ({ event: structuredClone(e) }));
  const packet = await generateEventReports(account, e, "team");
  expect(packet.reports).toHaveLength(1);
  expect(
    packet.reports[0].evidence.some((x) => x.id.startsWith("player-")),
  ).toBe(false);
  m.generate.mockClear();
  const individual = await generateEventReports(account, e, "players");
  expect(individual.complete).toBe(false);
  expect(individual.reports).toHaveLength(1);
  expect(m.generate).toHaveBeenCalledTimes(individual.reports.length);
});

it("invalidates new report snapshots on difficulty changes while retaining legacy fingerprints", () => {
  const e = event(),
    before = reportFingerprint(e, "team"),
    legacy = reportFingerprint(e, "team", "shot-tracker-event-v6");
  e.games[0].difficultyReady = true;
  e.games[0].difficultyRecords = [
    { shotId: "test", identity: "test", level: "C", revision: 1 },
  ];
  expect(reportFingerprint(e, "team")).not.toBe(before);
  expect(reportFingerprint(e, "team", "shot-tracker-event-v6")).toBe(legacy);
  const classified = reportFingerprint(e, "team");
  e.games[0].difficultyRecords[0].level = "B";
  expect(reportFingerprint(e, "team")).not.toBe(classified);
});
it("tracks advanced edits in new snapshots without invalidating saved v7 fingerprints", () => {
  const e = event(),
    old = reportFingerprint(e, "team", "shot-tracker-event-v7"),
    before = reportFingerprint(e, "team");
  e.games[0].advancedReady = true;
  e.games[0].advancedRecords = [
    {
      shotId: "one",
      identity: "one",
      revision: 1,
      valid: true,
      needsReview: false,
      values: { resultObservations: ["heavy"] },
      assessments: { results: "assessed" },
    },
  ];
  expect(reportFingerprint(e, "team")).not.toBe(before);
  expect(reportFingerprint(e, "team", "shot-tracker-event-v7")).toBe(old);
  const measured = reportFingerprint(e, "team");
  e.games[0].advancedRecords[0].values.resultObservations = [];
  expect(reportFingerprint(e, "team")).not.toBe(measured);
});

it("continues player checkpoints across requests and does not regenerate ready players", async () => {
  const e = event();
  m.source.mockImplementation(async () => ({ event: structuredClone(e) }));
  const progress: Record<string, ReportPacket["reports"][number]> = {};
  m.rpc.mockImplementation(async (name, args) => ({
    error: null,
    data: [
      "claim_shot_tracker_report_step",
      "claim_shot_tracker_report_edition",
    ].includes(name)
      ? { status: "claimed" }
      : name === "read_shot_tracker_reports"
        ? [
            {
              audience: "players",
              fingerprint: reportFingerprint(e, "players"),
              progress,
            },
          ]
        : name === "checkpoint_shot_tracker_report"
          ? !!(progress[args.p_key] = args.p_report)
          : true,
  }));
  let packet: ReportPacket;
  do {
    packet = await generateEventReports(account, e, "players");
  } while (packet.complete === false);
  expect(packet.reports).toHaveLength(reportPlayers(e).length);
  expect(m.generate).toHaveBeenCalledTimes(reportPlayers(e).length);
  expect(new Set(packet.reports.map((r) => r.playerId)).size).toBe(
    reportPlayers(e).length,
  );
  expect(JSON.stringify(packet).length).toBeLessThan(300000);
});
