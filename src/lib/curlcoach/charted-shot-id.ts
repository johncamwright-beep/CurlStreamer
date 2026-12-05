import { rockNumber } from "./lineup";
import type { ShotEvent } from "./model";
import type { StandaloneShotContext } from "./standalone-review";

// A flag can be saved before the throw is charted, even on a different device.
// Reusing a vacated slot starts a new identity and leaves old flags on the old throw.
export async function newChartedShotId(
  gameId: string,
  events: readonly ShotEvent[],
  { end, shot }: StandaloneShotContext,
) {
  const previous = events.findLast(
    (e) => e.shot?.end === end && rockNumber(e.shot) === shot,
  );
  const name = JSON.stringify([
    "curlcoach-shot-v1",
    gameId,
    end,
    shot,
    previous?.requestId ?? null,
  ]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(name),
  );
  const bytes = new Uint8Array(digest, 0, 16);
  // RFC 9562 UUIDv8 with a SHA-256 name-based payload.
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
