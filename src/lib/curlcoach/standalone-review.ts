import { flagDetailsSchema } from "./flag-details";
import { z } from "zod";
import {
  videoReviewSchema,
  withBroadcastReview,
  youtubeId,
  type BroadcastReview,
} from "./review";

const youtubeReviewLeadInSeconds = 7;

export const standaloneShotContextSchema = z.strictObject({
  end: z.number().int().min(1).max(20),
  shot: z.number().int().min(1).max(8),
});
export type StandaloneShotContext = z.infer<typeof standaloneShotContextSchema>;

export const standaloneReviewSchema = z.object({
  id: z.uuid(),
  audience: z.enum(["player", "team"]),
  flagDetails: flagDetailsSchema.optional(),
  playerId: z.string().nullable(),
  playerName: z.string().nullable(),
  note: z.string().max(4000),
  selectedAt: z.iso.datetime(),
  shotContext: standaloneShotContextSchema.optional(),
  linkedShotId: z.uuid().optional(),
  videoReview: videoReviewSchema.optional(),
});
export type StandaloneReview = z.infer<typeof standaloneReviewSchema>;
export function standaloneReviewVideo(
  review: StandaloneReview,
  broadcast?: BroadcastReview,
) {
  if (review.flagDetails?.hasVideo === false && !review.videoReview)
    return {
      url: "",
      positionSeconds: null,
      lookBackSeconds: 0,
      estimated: false,
    };
  const marker = review.flagDetails?.output;
  // Select only from recordings that the server authorized for this game.
  // A manual correction always takes precedence, even across replacement streams.
  if (marker && !review.videoReview) {
    const recording =
      broadcast &&
      [broadcast, ...(broadcast.previous ?? [])].find((candidate) => {
        try {
          return youtubeId(new URL(candidate.url)) === marker.videoId;
        } catch {
          return false;
        }
      });
    const at = Date.parse(review.selectedAt);
    const missing = {
      url: "",
      positionSeconds: null,
      lookBackSeconds: 0,
      estimated: true,
    };
    if (
      !recording ||
      (marker.stoppedAt !== undefined && at >= marker.stoppedAt)
    )
      return missing;
    const deliveryGaps = [
      ...(recording.deliveryGaps ?? []),
      ...marker.gaps.map(([stop, resume]) => ({
        stoppedAt: new Date(stop).toISOString(),
        resumedAt: new Date(resume).toISOString(),
      })),
    ];
    // recordingPosition unions overlapping Studio and server outages once.
    // Do not shift a frame-indexed selection by the legacy seven-second lead-in.
    const mapped = withBroadcastReview(
      { flaggedAt: review.selectedAt, videoReview: missing },
      { ...recording, deliveryGaps, previous: undefined },
    ).videoReview;
    return mapped.positionSeconds === null ? missing : mapped;
  }
  const { videoReview } = withBroadcastReview(
    {
      flaggedAt: review.selectedAt,
      videoReview: review.videoReview ?? {
        url: "",
        positionSeconds: null,
        lookBackSeconds: 0,
        estimated: true,
      },
    },
    broadcast,
  );
  // Add context after mapping the selected frame to its recording. A saved
  // manual correction already specifies the exact starting second.
  if (
    !review.videoReview &&
    videoReview.positionSeconds !== null &&
    youtubeId(new URL(videoReview.url))
  )
    return { ...videoReview, lookBackSeconds: youtubeReviewLeadInSeconds };
  return videoReview;
}
