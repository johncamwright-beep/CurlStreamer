import { NextResponse } from "next/server";
import { z } from "zod";
import { labEnabled } from "@/lib/curlcoach/access";
import { requireCoachAccount } from "@/lib/curlcoach/production-access";
import { formatScheduledStart } from "@/lib/team-hierarchy";
import { listTeamHierarchyGames } from "@/lib/team-hierarchy-service";
import { loadReportEvent } from "@/lib/providers/shot-tracker-reports";
import { gameReportIndex } from "@/lib/curlcoach/game-report";
import {
  gameEmailSelection,
  GameEmailError,
  previewGameReports,
} from "@/lib/providers/game-report-email";

const headers = { "Cache-Control": "private, no-store" };
const gameRow = z.object({
  id: z.uuid(),
  event_id: z.uuid().nullable(),
  game_status: z.string(),
  scheduled_start: z.string().nullish(),
  schedule_timezone: z.string().nullish(),
  game_number: z.number().nullable(),
  config: z.object({
    eventName: z.string(),
    homeName: z.string(),
    awayName: z.string(),
  }),
});
export async function GET(request: Request) {
  if (process.env.CURLCOACH_ENABLED !== "true" || labEnabled())
    return new NextResponse(null, { status: 404, headers });
  try {
    const account = await requireCoachAccount();
    if (!account)
      return NextResponse.json(
        { error: "Coaching access required." },
        { status: 403, headers },
      );
    const query = new URL(request.url).searchParams;
    if (query.size === 1 && query.get("eventId") === "standalone") {
      const event = await loadReportEvent(account, "standalone", true);
      return NextResponse.json(
        { games: gameReportIndex(event.games) },
        { headers },
      );
    }
    if (query.size) {
      const parsed = gameEmailSelection.safeParse(Object.fromEntries(query));
      if (!parsed.success)
        return NextResponse.json(
          { error: "Invalid game." },
          { status: 400, headers },
        );
      return NextResponse.json(await previewGameReports(account, parsed.data), {
        headers,
      });
    }
    const catalog = await listTeamHierarchyGames(account.user);
    if (!catalog.ok) throw Error("Schedule unavailable");
    const games = z
      .array(gameRow)
      .parse(catalog.value)
      .filter((g) => g.game_status !== "deleted")
      .sort((a, b) =>
        (b.scheduled_start ?? "").localeCompare(a.scheduled_start ?? ""),
      )
      .map((g) => ({
        id: g.id,
        eventId: g.event_id ?? "standalone",
        label: [
          g.config.eventName,
          g.game_number ? "Game " + g.game_number : "",
          g.config.homeName + " vs " + g.config.awayName,
          g.scheduled_start
            ? formatScheduledStart(
                g.scheduled_start,
                g.schedule_timezone ?? "America/Toronto",
              )
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      }));
    return NextResponse.json({ games }, { headers });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof GameEmailError
            ? error.message
            : "Game reports could not be loaded.",
      },
      { status: error instanceof GameEmailError ? error.status : 503, headers },
    );
  }
}
