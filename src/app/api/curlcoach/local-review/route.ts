import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { readTeamSettings } from "@/lib/providers/team-settings";
import { rosterPlayers } from "@/lib/providers/player-contacts";
import { listTeamHierarchyGames } from "@/lib/team-hierarchy-service";
import { NextResponse } from "next/server";
import { z } from "zod";
import { labEnabled, sameOrigin } from "@/lib/curlcoach/access";
import { requireCoachAccount } from "@/lib/curlcoach/production-access";
import { currentShots, emptyState } from "@/lib/curlcoach/model";
import { newChartedShotId } from "@/lib/curlcoach/charted-shot-id";
import { rockNumber } from "@/lib/curlcoach/lineup";
import {
  localReviewSaveSchema,
  localReviewCommand,
} from "@/lib/curlcoach/local-review";
import {
  loadCoachState,
  saveCoachState,
} from "@/lib/providers/curlcoach-store";
const headers = { "Cache-Control": "private, no-store" };
const gameEventSchema = z.object({
  id: z.uuid(),
  event_id: z.uuid().nullable(),
});
async function context(gameId: string) {
  const account = await requireCoachAccount();
  if (!account) return null;
  const scope = {
    organizationId: account.organizationId,
    actorUserId: account.userId,
    gameId,
  };
  const state = await loadCoachState(scope, {
    ...emptyState(),
    organizationId: scope.organizationId,
    gameId,
    roster: [],
  });
  return { account, scope, state };
}
const enabled = () => process.env.CURLCOACH_ENABLED === "true" && !labEnabled();
async function players(
  current: NonNullable<Awaited<ReturnType<typeof context>>>,
) {
  if (current.state.roster?.length) return current.state.roster;
  const { settings } = await readTeamSettings(current.scope.organizationId);
  return rosterPlayers(current.scope.organizationId, settings);
}
export async function GET(request: Request) {
  if (!enabled()) return new NextResponse(null, { status: 404, headers });
  const parsed = z
    .uuid()
    .safeParse(new URL(request.url).searchParams.get("game"));
  if (!parsed.success) return new NextResponse(null, { status: 400, headers });
  try {
    const current = await context(parsed.data);
    if (!current) return new NextResponse(null, { status: 403, headers });
    // API roles cannot query games directly. The catalog RPC verifies the
    // actor's active team and excludes deleted games.
    const catalog = await listTeamHierarchyGames(current.account.user);
    if (!catalog.ok) {
      if (catalog.kind === "authorization") throw Error("Game unavailable");
      return NextResponse.json(
        {
          error: "Could not load the game's event. Tap Reload shots to retry.",
        },
        { status: 503, headers },
      );
    }
    const game = gameEventSchema.safeParse(
      catalog.value.find(
        (row) =>
          typeof row === "object" &&
          row !== null &&
          "id" in row &&
          row.id === parsed.data,
      ),
    );
    if (!game.success) throw Error("Game unavailable");
    return NextResponse.json(
      {
        eventId: game.data.event_id ?? "standalone",
        revision: current.state.revision,
        players: await players(current),
        accountScope: {
          actorId: current.scope.actorUserId,
          organizationId: current.scope.organizationId,
        },
        shots: currentShots(current.state.events).map((shot) => ({
          id: shot.id,
          playerId: shot.playerId,
          end: shot.end,
          stone: shot.stone,
          position: shot.position,
          type: shot.type,
          player:
            current.state.roster?.find((player) => player.id === shot.playerId)
              ?.name ?? shot.position,
          note: shot.note,
          flagged: shot.flagged,
        })),
      },
      { headers },
    );
  } catch {
    return NextResponse.json(
      { error: "This game's recorded shots could not be opened." },
      { status: 403, headers },
    );
  }
}
const linkInput = z.strictObject({
  gameId: z.uuid(),
  reviewId: z.uuid(),
  shotId: z.uuid(),
});
export async function PATCH(request: Request) {
  if (!enabled()) return new NextResponse(null, { status: 404, headers });
  if (!sameOrigin(request))
    return new NextResponse(null, { status: 403, headers });
  const parsed = linkInput.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new NextResponse(null, { status: 400, headers });
  try {
    const current = await context(parsed.data.gameId);
    if (!current) return new NextResponse(null, { status: 403, headers });
    const shot = currentShots(current.state.events).find(
      (s) => s.id === parsed.data.shotId,
    );
    if (!shot) return new NextResponse(null, { status: 404, headers });
    const { error } = await createAdminSupabaseClient().rpc(
      "link_review_to_shot",
      {
        p_actor: current.scope.actorUserId,
        p_org: current.scope.organizationId,
        p_game: current.scope.gameId,
        p_review: parsed.data.reviewId,
        p_shot: shot.id,
        p_player: shot.playerId,
      },
    );
    if (error) return new NextResponse(null, { status: 409, headers });
    return new NextResponse(null, { status: 204, headers });
  } catch {
    return new NextResponse(null, { status: 503, headers });
  }
}
export async function POST(request: Request) {
  if (!enabled()) return new NextResponse(null, { status: 404, headers });
  if (!sameOrigin(request))
    return new NextResponse(null, { status: 403, headers });
  const input = localReviewSaveSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!input.success)
    return NextResponse.json(
      { error: "Invalid local review." },
      { status: 400, headers },
    );
  try {
    const current = await context(input.data.review.gameId);
    if (!current) return new NextResponse(null, { status: 403, headers });
    if (input.data.shotId === null) {
      const review = input.data.review;
      const player =
        review.audience === "player"
          ? (await players(current)).find((p) => p.id === input.data.playerId)
          : undefined;
      if (review.audience === "player" && !player)
        return NextResponse.json(
          { error: "Choose a player from this team's roster." },
          { status: 400, headers },
        );
      const chartedShotId = input.data.chartedShotId;
      if (chartedShotId) {
        const shots = currentShots(current.state.events);
        const shot = shots.find((s) => s.id === chartedShotId);
        const slot = review.shotContext!;
        const valid = shot
          ? review.audience === "team" || shot.playerId === player?.id
          : !shots.some(
              (s) => s.end === slot.end && rockNumber(s) === slot.shot,
            ) &&
            chartedShotId ===
              (await newChartedShotId(
                current.scope.gameId,
                current.state.events,
                slot,
              ));
        if (!valid)
          return NextResponse.json(
            { error: "This flag no longer matches the selected shot." },
            { status: 409, headers },
          );
      }
      const admin = createAdminSupabaseClient();
      const parameters = {
        p_actor: current.scope.actorUserId,
        p_org: current.scope.organizationId,
        p_game: current.scope.gameId,
        p_request: review.id,
        p_audience: review.audience,
        p_player: player?.id ?? null,
        p_name: player?.name ?? null,
        p_note: review.notes,
        p_selected: review.selectedAt,
        ...(review.flagDetails && {
          p_flag: review.flagDetails,
          p_end: null,
          p_shot: null,
        }),
        ...(review.shotContext && {
          p_end: review.shotContext.end,
          p_shot: review.shotContext.shot,
        }),
      };
      let { error } = await admin.rpc("save_standalone_review", parameters);
      // Mixed-version rollout. An older database may reject only the new
      // optional marker. Keep the original selection and request id intact.
      if (
        error?.code === "23514" &&
        error.message.includes("standalone_flag_details_check") &&
        review.flagDetails?.output
      ) {
        const flag = { ...review.flagDetails };
        delete flag.output;
        ({ error } = await admin.rpc("save_standalone_review", {
          ...parameters,
          p_flag: flag,
        }));
      }
      if (error) throw Error("Review storage unavailable");
      if (chartedShotId) {
        const link = await admin.rpc("link_review_to_shot", {
          p_actor: current.scope.actorUserId,
          p_org: current.scope.organizationId,
          p_game: current.scope.gameId,
          p_review: review.id,
          p_shot: chartedShotId,
          p_player: player?.id ?? null,
        });
        if (link.error) throw Error("Review link unavailable");
      }
      return NextResponse.json({ saved: true }, { headers });
    }
    const command = localReviewCommand(current.state, input.data);
    await saveCoachState(current.scope, current.state, command);
    return NextResponse.json({ saved: true }, { headers });
  } catch {
    return NextResponse.json(
      {
        error:
          "Could not save this flag. Reload and try again; your selection and notes are still here.",
      },
      { status: 409, headers },
    );
  }
}
