import { expect, it } from "vitest";
import { observeOutput, outputIndexSchema } from "./output-index";
import {
  packPreview,
  unpackPreview,
  createPreviewBuffer,
} from "./rolling-preview";
import { reviewLink } from "./review";
import {
  standaloneReviewVideo,
  type StandaloneReview,
} from "./standalone-review";

const videoId = "abcdeFGHijk";
const zero = Date.parse("2026-12-05T01:00:00Z");
const at = (s: number) => zero + 1000 * s;
const iso = (s: number) => new Date(at(s)).toISOString();
const sample = (s: number, totalFrames: number) => ({
  capturedAt: at(s),
  sentKbps: 2300,
  totalFrames,
});
const first = observeOutput(videoId, undefined, sample(60, 1800), true)!;
const recording = { url: "https://youtu.be/" + videoId, startedAt: iso(0) };
const marker = { videoId, gaps: [[at(60), at(90)]] as [number, number][] };
const flag: StandaloneReview = {
  id: "00000000-0000-4000-8000-000000000001",
  audience: "team",
  playerId: null,
  playerName: null,
  note: "",
  selectedAt: iso(120),
  flagDetails: { kind: "miss", hasVideo: true, output: marker },
};

it("measures encoder restarts and confirmed stops without treating missed health updates or a hold card as lost video", () => {
  expect(observeOutput(videoId, first, sample(92, 2760), true)?.gaps).toEqual(
    [],
  );
  expect(observeOutput(videoId, first, sample(92, 60), true)?.gaps).toEqual(
    marker.gaps,
  );
  const stopped = observeOutput(videoId, first, sample(62, 1800), false)!;
  expect(stopped.stoppedAt).toBe(at(60));
  expect(observeOutput(videoId, stopped, sample(90, 1801), true)?.gaps).toEqual(
    marker.gaps,
  );
  expect(
    observeOutput("NEWID123456", stopped, sample(90, 1801), true)?.gaps,
  ).toEqual([]);
  expect(observeOutput(videoId, stopped, sample(35, 100), true)).toBe(stopped);
});
it("carries the OBS marker on its own preview image and accepts legacy JPEG packets", () => {
  const jpeg = new Uint8Array([255, 216, 255, 217]).buffer;
  const plain = packPreview(at(120), jpeg);
  const packet = unpackPreview(packPreview(at(120), jpeg, marker))!;
  expect(packet.data).toEqual(plain);
  expect(unpackPreview(plain)?.data).toEqual(plain);
  const buffer = createPreviewBuffer();
  expect(buffer.append(packet.data, packet.output)).toBe(true);
  expect(buffer.snapshot()[0]).toMatchObject({ at: at(120), output: marker });
  expect(unpackPreview(new ArrayBuffer(50))).toBeUndefined();
  buffer.clear();
});
it("deduplicates overlapping outage evidence and keeps a flag on the right recording after replacement", () => {
  const broadcast = {
    url: "https://youtu.be/NEWID123456",
    startedAt: iso(100),
    previous: [
      {
        ...recording,
        deliveryGaps: [{ stoppedAt: iso(70), resumedAt: iso(90) }],
      },
    ],
  };
  expect(reviewLink(standaloneReviewVideo(flag, broadcast))).toContain(
    "v=" + videoId + "&t=90s",
  );
  expect(
    standaloneReviewVideo({ ...flag, selectedAt: iso(80) }, broadcast).url,
  ).toBe("");
  expect(standaloneReviewVideo(flag, { ...broadcast, previous: [] }).url).toBe(
    "",
  );
  const manual = {
    url: recording.url,
    positionSeconds: 77,
    lookBackSeconds: 0,
  };
  expect(
    standaloneReviewVideo({ ...flag, videoReview: manual }, broadcast),
  ).toEqual(manual);
  expect(
    standaloneReviewVideo(
      {
        ...flag,
        flagDetails: {
          kind: "highlight",
          output: { ...marker, stoppedAt: at(112) },
        },
      },
      recording,
    ).url,
  ).toBe("");
});
it("rejects invalid marker video identifiers, negative gaps and unbounded metadata", () => {
  for (const invalid of [
    { ...marker, videoId: "https://wrong.com" },
    { ...marker, gaps: [[4, 3]] },
    { ...marker, gaps: Array(33).fill([3, 5]) },
  ]) {
    expect(outputIndexSchema.safeParse(invalid).success).toBe(false);
  }
});
