import { beforeEach, expect, it, vi } from "vitest";
import { sampleEvent } from "@/lib/curlcoach/event";
import type { CoachAccount } from "@/lib/curlcoach/production-access";
const m = vi.hoisted(() => ({
  load: vi.fn(),
  states: vi.fn(),
  contacts: vi.fn(),
  finish: vi.fn(),
  send: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock("./curlcoach-production-streamer", () => ({
  loadProductionStreamerEvent: m.load,
}));
vi.mock("./curlcoach-store", () => ({ loadCoachStates: m.states }));
vi.mock("./shot-tracker-difficulty", () => ({ loadEventDifficulty: vi.fn() }));
vi.mock("./player-contacts", () => ({
  readPlayerContacts: m.contacts,
  readCoachContacts: vi.fn().mockResolvedValue(["", ""]),
}));
vi.mock("@/lib/game-completion", () => ({
  readGameCompletionSummary: m.finish,
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc: m.rpc }),
}));
vi.mock("./report-email-transport", () => ({
  deliverReportEmail: m.send,
  reportMailConfig: () => ({ success: true }),
}));
vi.mock("@/lib/curlcoach/report-pdf", () => ({
  renderReportPDF: async (layout: { title: string }) => ({
    output: () => Buffer.from(layout.title),
  }),
}));
import { previewGameReports, sendGameReports } from "./game-report-email";
const account = {
  organizationId: "team",
  userId: "coach",
  user: { email: "coach@example.org" },
} as CoachAccount;
function fixture() {
  const event = sampleEvent("shorty-example"),
    game = event.games[0];
  event.organizationId = "team";
  event.games = [game];
  game.state.roster = [
    { id: "lead", name: "Alex", position: "Lead" },
    { id: "second", name: "Pat", position: "Second" },
  ];
  game.state.lineup = ["lead", "second"];
  m.states.mockResolvedValue([game.state]);
  m.load.mockResolvedValue({ event });
  m.contacts.mockResolvedValue([
    {
      player_id: "lead",
      player_name: "Alex",
      email: "alex@example.org",
      parent_email: null,
    },
    {
      player_id: "second",
      player_name: "Pat",
      email: null,
      parent_email: "parent@example.org",
    },
  ]);
  return { event, selection: { gameId: game.id, eventId: event.id } };
}
async function confirmed(selection: ReturnType<typeof fixture>["selection"]) {
  const { previewRevision } = await previewGameReports(account, selection);
  return sendGameReports(account, { ...selection, previewRevision });
}
beforeEach(() => {
  vi.clearAllMocks();
  m.rpc.mockImplementation(async (_rpc, args) => ({
    data: args.p_result ?? "claimed",
  }));
  m.send.mockResolvedValue("accepted");
});
it("submits separate personal PDFs using the saved contact or parent and never accepts a client address", async () => {
  const { selection } = fixture();
  const response = await confirmed(selection);
  expect(response.results).toEqual(
    expect.arrayContaining([
      { name: "Alex", status: "accepted" },
      { name: "Pat", status: "accepted" },
    ]),
  );
  expect(m.send.mock.calls.map(([mail]) => mail.to)).toEqual(
    expect.arrayContaining([["alex@example.org"], ["parent@example.org"]]),
  );
  const mail = m.send.mock.calls.find(
    ([email]) => email.to[0] === "alex@example.org",
  )![0];
  expect(mail.pdf.toString()).toBe("Alex");
  expect(mail.extraPDF.pdf.toString()).toBe("Team game report");
  expect(mail.cc).not.toContain("parent@example.org");
});
it("previews the PDFs without delivery, and requires another preview when recipients change", async () => {
  const { selection } = fixture();
  const { reports, previewRevision } = await previewGameReports(
    account,
    selection,
  );
  expect(reports.map((r) => r.title)).toContain("Team game report");
  expect(m.rpc).not.toHaveBeenCalled();
  expect(m.send).not.toHaveBeenCalled();
  m.contacts.mockResolvedValue([]);
  await expect(
    sendGameReports(account, { ...selection, previewRevision }),
  ).rejects.toMatchObject({ status: 409 });
  expect(m.send).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
});
it("skips a mismatched contact and never retries an uncertain delivery", async () => {
  const { selection } = fixture();
  m.contacts.mockResolvedValue([
    {
      player_id: "lead",
      player_name: "Different name",
      email: "other@example.org",
    },
    { player_id: "second", player_name: "Pat", email: "pat@example.org" },
  ]);
  m.rpc.mockResolvedValue({ data: "unknown" });
  expect((await confirmed(selection)).results).toEqual(
    expect.arrayContaining([
      { name: "Alex", status: "missing_contact" },
      { name: "Pat", status: "unknown" },
    ]),
  );
  expect(m.send).not.toHaveBeenCalled();
});
it("rejects a game outside the selected organization before reading contacts or sending", async () => {
  const { selection, event } = fixture();
  event.organizationId = "other";
  await expect(confirmed(selection)).rejects.toMatchObject({
    status: 404,
  });
  expect(m.contacts).not.toHaveBeenCalled();
  expect(m.send).not.toHaveBeenCalled();
});
