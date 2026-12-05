import type {
  EventRecord,
  ScheduledGameRecord,
} from "@/lib/team-hierarchy-data";
import { isConditionalPlayoff } from "@/lib/playoffs";

export type ThumbnailScheduleEntry = {
  id: string;
  scheduledStart: string;
  label: string;
  conditional: boolean;
};
type ThumbnailGame = Pick<
  ScheduledGameRecord,
  "id" | "eventId" | "gameNumber" | "scheduledStart" | "config"
>;

/** Uses the already-authorized hierarchy; includes the newly saved game once. */
export function thumbnailScheduleDetails(
  games: ScheduledGameRecord[],
  events: EventRecord[],
  current: ThumbnailGame,
) {
  const event = events.find((candidate) => candidate.id === current.eventId);
  const rows = current.eventId
    ? [...games.filter((game) => game.id !== current.id), current]
        .filter(
          (game) =>
            game.eventId === current.eventId &&
            game.scheduledStart &&
            Number.isFinite(Date.parse(game.scheduledStart)),
        )
        .sort(
          (a, b) =>
            Date.parse(a.scheduledStart!) - Date.parse(b.scheduledStart!) ||
            a.id.localeCompare(b.id),
        )
        .map((game): ThumbnailScheduleEntry => ({
          id: game.id,
          scheduledStart: game.scheduledStart!,
          label: isConditionalPlayoff(game.config)
            ? game.config.playoffRound!
            : game.config.awayName.replace(/^Team\s+/i, ""),
          conditional: isConditionalPlayoff(game.config),
        }))
    : [];
  return {
    currentGameId: current.id,
    eventTitle: event
      ? [event.showLevel ? event.level : null, event.name]
          .filter(Boolean)
          .join(" ")
      : "Single Game",
    gameNumber: current.gameNumber,
    playoffRound: current.config.playoffRound ?? undefined,
    location: event?.location ?? undefined,
    schedule: rows,
  };
}
