import { isConditionalPlayoff, playoffRounds } from "@/lib/playoffs";
import { loadStandaloneReviews } from "./standalone-reviews";
import { opponentSeasonSchema } from "@/lib/opponent-seasons";
import { readGameCompletionSummary } from "@/lib/game-completion";
import { loadCoachBroadcastReviews } from "./curlcoach-video";
import { loadReviewCorrections } from "./shot-review-corrections";
import { isCurrentGame, preferredGame } from "@/lib/current-game";
import "server-only";
import { z } from "zod";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import {
  requireCoachAccount,
  type CoachAccount,
} from "@/lib/curlcoach/production-access";
import { readTeamSettings } from "@/lib/providers/team-settings";
import { rosterPlayers } from "./player-contacts";
import {
  listOpponentSeasons,
  listEvents,
  listSeasons,
  listTeamHierarchyGames,
} from "@/lib/team-hierarchy-service";
import { emptyState } from "@/lib/curlcoach/model";
import { scoreboard, type CoachEvent } from "@/lib/curlcoach/event";
import type { GameConfig, ScoreEvent } from "@/lib/types";

const endSchema = z.object({
  end: z.number().int().positive(),
  team: z.enum(["home", "away"]).nullable(),
  points: z.number().int().min(0).max(8),
  blank: z.boolean(),
});
const MAX_CONCURRENT_SCORE_READS = 4;

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  limit: number,
  mapper: (value: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let next = 0;
  const worker = async () => {
    while (next < values.length) {
      const index = next++;
      results[index] = await mapper(values[index]!, index);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, values.length) }, () => worker()),
  );
  return results;
}
/** Read-only integration. Revalidate account and event membership on every request. */
export async function loadProductionStreamerEvent(
  eventId?: string,
  gameId?: string,
  seasonId?: string,
  requestAccount?: CoachAccount,
  options: {
    details?: boolean;
    includeHistory?: boolean;
    includeGameRecording?: boolean;
  } = {},
) {
  // The route may pass an account it just authorized. Direct callers establish
  // the same request-local scope here; this is never cached across requests.
  const account = requestAccount ?? (await requireCoachAccount());
  if (!account) throw new Error("Private coaching access is required.");
  const details = options.details !== false;
  const settingsResult = readTeamSettings(account.organizationId);
  const hierarchyResult = Promise.all([
    listEvents(account.user),
    listTeamHierarchyGames(account.user),
    details
      ? listSeasons(account.user)
      : Promise.resolve({ ok: true as const, value: [] }),
    details
      ? listOpponentSeasons(account.user)
      : Promise.resolve({ ok: true as const, value: [] }),
  ]);
  const [{ settings }, [events, games, seasonResult, opponentSeasons]] =
    await Promise.all([settingsResult, hierarchyResult]);
  // Snapshot the existing team roster. Never substitute the lab's example players.
  const roster = rosterPlayers(account.organizationId, settings);
  if (!events.ok || !games.ok || !seasonResult.ok || !opponentSeasons.ok)
    throw new Error("Team event data is unavailable.");
  const seasonProfiles = z
    .array(opponentSeasonSchema)
    .parse(opponentSeasons.value);
  const seasons = z
    .array(z.object({ id: z.string().uuid(), name: z.string() }))
    .parse(seasonResult.value);
  const catalog = z
    .array(
      z.object({
        id: z.string().uuid(),
        name: z.string(),
        season_id: z.string().uuid().nullable().optional(),
        start_date: z.string().nullable().optional(),
      }),
    )
    .parse(events.value)
    .map(({ season_id, start_date, ...event }) => ({
      ...event,
      ...(start_date ? { startDate: start_date } : {}),
      seasonId: season_id ?? "unassigned",
    }));
  if (
    z
      .array(
        z.object({ event_id: z.string().nullable(), game_status: z.string() }),
      )
      .parse(games.value)
      .some(
        (game) => game.event_id === null && game.game_status !== "deleted",
      ) ||
    eventId === "standalone"
  )
    catalog.push({
      id: "standalone",
      name: "Single games",
      seasonId: "unassigned",
    });
  if (!catalog.length)
    catalog.push({
      id: "no-games",
      name: "No scheduled games",
      seasonId: "unassigned",
    });
  seasons.push({ id: "unassigned", name: "No season assigned" });
  if (seasonId && !seasons.some((season) => season.id === seasonId))
    throw new Error("Season unavailable for this organization.");
  const candidates = z
    .array(
      z.object({
        id: z.string(),
        event_id: z.string().nullable(),
        game_status: z.string(),
        scheduled_start: z.string().nullable().optional(),
        timezone: z.string().nullable().optional(),
        config: z
          .object({
            playoffRound: z.enum(playoffRounds).nullish(),
            playoffConfirmed: z.boolean().optional(),
          })
          .optional(),
      }),
    )
    .parse(games.value)
    .filter((game) => !isConditionalPlayoff(game.config ?? {}))
    .filter((g) => g.game_status !== "deleted")
    .map((g) => ({
      ...g,
      scheduledStart: g.scheduled_start,
      status: g.game_status,
    }));
  const recommended = preferredGame(candidates);
  const eventDates = z
    .array(
      z.object({
        id: z.string(),
        start_date: z.string().optional(),
        end_date: z.string().optional(),
        timezone: z.string().optional(),
        archived_at: z.string().nullable().optional(),
      }),
    )
    .parse(events.value);
  const currentEvent = eventDates.find((e) => {
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: e.timezone ?? "America/Toronto",
    }).format(new Date());
    return (
      !e.archived_at &&
      e.start_date &&
      e.end_date &&
      e.start_date <= today &&
      e.end_date >= today
    );
  });
  const defaultEvent =
    recommended &&
    isCurrentGame(
      recommended.scheduledStart,
      recommended.timezone ?? "America/Toronto",
    )
      ? (recommended.event_id ?? "standalone")
      : (currentEvent?.id ??
        (recommended
          ? (recommended.event_id ?? "standalone")
          : catalog[0]?.id));
  const selected = seasonId
    ? { id: "all", name: "All events", seasonId }
    : catalog.find((event) => event.id === (eventId || defaultEvent));
  if (!selected) throw new Error("Event unavailable for this organization.");
  const selectedDate = catalog.find(
    (entry) => entry.id === selected.id,
  )?.startDate;
  const historicalIds = new Set(
    options.includeHistory && selectedDate && selected.seasonId !== "unassigned"
      ? catalog
          .filter(
            (entry) =>
              entry.seasonId === selected.seasonId &&
              entry.startDate &&
              entry.startDate < selectedDate,
          )
          .map((entry) => entry.id)
      : [],
  );
  const rows = z
    .array(
      z.object({
        id: z.string().uuid(),
        event_id: z.string().uuid().nullable(),
        season_id: z.string().uuid().nullable().optional(),
        opponent_id: z.string().uuid().nullable().optional(),
        scheduled_start: z.string().nullable().optional(),
        timezone: z.string().nullable().optional(),
        schedule_timezone: z.string().nullish(),
        game_number: z.number().nullable(),
        game_label: z.string().nullable(),
        game_status: z.string(),
        config: z.object({
          playoffRound: z.enum(playoffRounds).nullish(),
          playoffConfirmed: z.boolean().optional(),
          eventName: z.string(),
          homeName: z.string(),
          awayName: z.string(),
          scheduledEnds: z.union([z.literal(8), z.literal(10)]),
          initialHammer: z.enum(["home", "away"]).optional(),
        }),
        completion_result: z
          .object({ ends: z.array(endSchema), outcome: z.string().optional() })
          .nullable()
          .optional(),
      }),
    )
    .parse(games.value)
    .filter((game) => !isConditionalPlayoff(game.config ?? {}))
    .filter(
      (game) =>
        (seasonId
          ? (game.season_id ??
              catalog.find((event) => event.id === game.event_id)?.seasonId ??
              "unassigned") === seasonId
          : game.event_id ===
              (selected.id === "standalone" ? null : selected.id) ||
            historicalIds.has(game.event_id ?? "")) &&
        game.game_status !== "deleted" &&
        (!gameId || game.id === gameId),
    );
  // Use the same game number in a single-game email as in the full event.
  const eventPositions = new Map<string | null, number>();
  const fallbackNumbers = new Map<string, number>();
  for (const row of candidates) {
    const number = (eventPositions.get(row.event_id) ?? 0) + 1;
    eventPositions.set(row.event_id, number);
    fallbackNumbers.set(row.id, number);
  }
  const event: CoachEvent = {
    id: selected.id,
    name: selected.name,
    source: "streamer",
    organizationId: account.organizationId,
    seasonId: selected.seasonId,
    startDate: catalog.find((entry) => entry.id === selected.id)?.startDate,
    games: [],
  };
  const broadcastReviews =
    (gameId && !options.includeGameRecording) || !details
      ? Promise.resolve<Awaited<ReturnType<typeof loadCoachBroadcastReviews>>>(
          {},
        )
      : loadCoachBroadcastReviews(
          account.organizationId,
          rows.map((row) => row.id),
          account.userId,
        );
  const standaloneReviews = details
    ? await loadStandaloneReviews(
        account,
        rows.map((row) => row.id),
      )
    : {};
  const reviewCorrections = details
    ? await loadReviewCorrections(
        account,
        rows.map((row) => row.id),
      )
    : {};
  event.games = await mapWithConcurrency(
    rows,
    MAX_CONCURRENT_SCORE_READS,
    async (row) => {
      const ends =
        row.completion_result?.outcome === "no_result"
          ? undefined
          : row.completion_result?.ends;
      let scoreEvents: ScoreEvent[] = [];
      let available = !!ends;
      if (ends)
        scoreEvents = ends.map((score, i) => ({
          id: String(i),
          at: 0,
          type: "end",
          score,
        }));
      else if (details) {
        // IDs come only from the account-scoped listing above, never the caller.
        const { data: snapshot, error: readError } =
          await createAdminSupabaseClient().rpc("read_game_state", {
            p_game_id: row.id,
          });
        // Completed games intentionally have no live state. Read their saved
        // line score rather than depending on the scheduling-list projection.
        if (
          !readError &&
          snapshot?.[0]?.outcome === "closed" &&
          row.completion_result?.outcome !== "no_result"
        ) {
          const completion = await readGameCompletionSummary(row.id);
          if (completion && completion.result.outcome !== "no_result") {
            const completedEnds = z
              .array(endSchema)
              .parse(completion.result.ends);
            scoreEvents = completedEnds.map((score, i) => ({
              id: String(i),
              at: 0,
              type: "end",
              score,
            }));
            available = completedEnds.length > 0;
          }
        }
        const state = snapshot?.[0]?.state;
        if (!readError && snapshot?.[0]?.outcome === "active" && state) {
          scoreEvents = z
            .array(
              z.discriminatedUnion("type", [
                z.object({
                  type: z.literal("end"),
                  id: z.string(),
                  at: z.number(),
                  score: endSchema,
                }),
                z.object({
                  type: z.literal("hammer"),
                  id: z.string(),
                  at: z.number(),
                  team: z.enum(["home", "away"]),
                }),
                z.object({
                  type: z.literal("undo"),
                  id: z.string(),
                  at: z.number(),
                  targetId: z.string(),
                }),
              ]),
            )
            .parse(state.scoreEvents);
          available = true;
        }
      }
      return {
        id: row.id,
        eventId: row.event_id ?? "standalone",
        seasonId:
          row.season_id ??
          catalog.find((entry) => entry.id === row.event_id)?.seasonId ??
          "unassigned",
        label:
          row.game_label ||
          `Game ${row.game_number ?? fallbackNumbers.get(row.id)}`,
        teamName: row.config.homeName,
        opponent: row.config.awayName,
        competitionLevel:
          seasonProfiles.find(
            (p) =>
              p.opponent_id === row.opponent_id &&
              p.season_id === row.season_id,
          )?.level ?? null,
        scheduledEnds: row.config.scheduledEnds,
        scheduledStart: row.scheduled_start,
        timezone: row.schedule_timezone ?? row.timezone,
        status: row.game_status,
        // The scheduling form stores the owning team in homeName.
        side: "home",
        initialHammer: row.config.initialHammer ?? null,
        scoreboardAvailable: available,
        broadcastReview: (await broadcastReviews)[row.id],
        reviewCorrections: reviewCorrections[row.id],
        standaloneReviews: standaloneReviews[row.id],
        ends: scoreboard(row.config as GameConfig, scoreEvents, "home"),
        state: {
          ...emptyState(),
          organizationId: event.organizationId,
          gameId: row.id,
          roster,
          revision: 0,
          status: "open",
        },
      };
    },
  );
  if (options.includeHistory) {
    event.performanceHistory = catalog
      .filter((entry) => historicalIds.has(entry.id))
      .map((entry) => ({
        ...event,
        id: entry.id,
        name: entry.name,
        startDate: entry.startDate,
        performanceHistory: undefined,
        games: event.games.filter((game) => game.eventId === entry.id),
      }))
      .filter((past) => past.games.length > 0);
    event.games = event.games.filter((game) => game.eventId === selected.id);
  }
  return { event, catalog, seasons, actor: account.userId };
}
