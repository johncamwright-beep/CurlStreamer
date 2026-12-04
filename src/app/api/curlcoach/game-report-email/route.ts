import { NextResponse } from "next/server";
import { sameOrigin, labEnabled } from "@/lib/curlcoach/access";
import { requireCoachAccount } from "@/lib/curlcoach/production-access";
import {
  gameEmailSelection,
  GameEmailError,
  sendGameReports,
} from "@/lib/providers/game-report-email";
export const runtime = "nodejs";
export const maxDuration = 120;
function reply(body: unknown, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}
export async function POST(request: Request) {
  if (process.env.CURLCOACH_ENABLED !== "true" || labEnabled())
    return new NextResponse(null, { status: 404 });
  if (!sameOrigin(request))
    return reply({ error: "Open Games on this website." }, 403);
  try {
    const input = gameEmailSelection.safeParse(
      await request.json().catch(() => null),
    );
    if (!input.success) return reply({ error: "Invalid game." }, 400);
    const account = await requireCoachAccount();
    if (!account)
      return reply({ error: "ShotTracker coaching access required." }, 403);
    return reply(await sendGameReports(account, input.data));
  } catch (error) {
    return error instanceof GameEmailError
      ? reply({ error: error.message }, error.status)
      : reply(
          { error: "Game reports are temporarily unavailable. Try again." },
          503,
        );
  }
}
