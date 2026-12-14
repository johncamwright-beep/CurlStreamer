import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";
import { requireCoachAccount } from "@/lib/curlcoach/production-access";
import { sendGameReports } from "@/lib/providers/game-report-email";

vi.mock("@/lib/curlcoach/production-access", () => ({
  requireCoachAccount: vi.fn(),
}));
vi.mock("@/lib/providers/game-report-email", async (original) => ({
  ...(await original<typeof import("@/lib/providers/game-report-email")>()),
  sendGameReports: vi.fn(),
}));

const selection = {
  previewRevision: "c".repeat(64),
  eventId: "standalone",
  gameId: "8953da99-ad32-4016-a00e-d030878822aa",
};
function request(input: unknown = selection, origin = "https://example.org") {
  return new Request("https://example.org/api/curlcoach/game-report-email", {
    method: "POST",
    headers: { origin },
    body: JSON.stringify(input),
  });
}
beforeEach(() => {
  vi.stubEnv("CURLCOACH_ENABLED", "true");
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());
it("rejects a foreign origin and client-supplied recipients before sending", async () => {
  expect((await POST(request(selection, "https://other.example"))).status).toBe(
    403,
  );
  expect(
    (await POST(request({ ...selection, to: ["visitor@example.org"] }))).status,
  ).toBe(400);
  expect(
    (
      await POST(
        request({ eventId: selection.eventId, gameId: selection.gameId }),
      )
    ).status,
  ).toBe(400);
  expect(requireCoachAccount).not.toHaveBeenCalled();
  expect(sendGameReports).not.toHaveBeenCalled();
});
it("requires coaching access", async () => {
  vi.mocked(requireCoachAccount).mockResolvedValue(null);
  expect((await POST(request())).status).toBe(403);
  expect(sendGameReports).not.toHaveBeenCalled();
});
it("uses the verified account and returns private delivery receipts", async () => {
  const account = {
    userId: "coach",
    organizationId: "org",
    user: {},
  } as NonNullable<Awaited<ReturnType<typeof requireCoachAccount>>>;
  vi.mocked(requireCoachAccount).mockResolvedValue(account);
  const receipt = { results: [{ name: "Pat", status: "accepted" }] };
  vi.mocked(sendGameReports).mockResolvedValue(receipt);
  const response = await POST(request());
  expect(sendGameReports).toHaveBeenCalledWith(account, selection);
  expect(await response.json()).toEqual(receipt);
  expect(response.headers.get("cache-control")).toContain("no-store");
});
