import {
  outputIndex,
  outputIndexSchema,
  type OutputIndex,
} from "./output-index";
export const indexedPreviewProtocol = "obs-index-v1";

// The legacy packet starts directly with JPEG SOI after the timestamp.
// A negotiated envelope keeps the marker and picture together even when
// the unordered data channel loses or reorders packets.
export function unpackPreview(packet: ArrayBuffer) {
  if (packet.byteLength < 12) return;
  const view = new DataView(packet);
  const length = view.getUint16(8);
  if (length === 0xffd8) return { data: packet, output: undefined };
  if (!length || length > 2048 || packet.byteLength < length + 14) return;
  try {
    const output = outputIndexSchema.parse(
      JSON.parse(new TextDecoder().decode(new Uint8Array(packet, 10, length))),
    );
    const bytes = new Uint8Array(packet.byteLength - 2 - length);
    bytes.set(new Uint8Array(packet, 0, 8));
    bytes.set(new Uint8Array(packet, 10 + length), 8);
    return { data: bytes.buffer, output };
  } catch {
    return;
  }
}
export function packPreview(
  at: number,
  jpeg: ArrayBuffer,
  output?: OutputIndex,
) {
  const marker = output
    ? new TextEncoder().encode(JSON.stringify(output))
    : undefined;
  const offset = marker ? 10 + marker.length : 8;
  const packet = new Uint8Array(offset + jpeg.byteLength);
  const view = new DataView(packet.buffer);
  view.setFloat64(0, at);
  if (marker) {
    view.setUint16(8, marker.length);
    packet.set(marker, 10);
  }
  packet.set(new Uint8Array(jpeg), offset);
  return packet.buffer;
}

/** One bounded, in-memory preview per visible chart. Times come from Studio's clock. */
export type PreviewFrame = { at: number; jpeg: Blob; output?: OutputIndex };
export type PreviewBuffer = ReturnType<typeof createPreviewBuffer>;
export const previewFreshMs = 3500;
const previewHistoryMs = 120_000;
const maxFrameBytes = 48 * 1024;
let picture: { gameId: string; image: HTMLImageElement; at: number } | null =
  null;

export function setProgramPicture(
  gameId: string,
  image: HTMLImageElement | null,
) {
  if (image) picture = { gameId, image, at: Date.now() };
  else if (picture?.gameId === gameId) picture = null;
}

/** Sample the picture Studio has already decoded. Drop frames under backpressure. */
export function streamProgramPictures(
  gameId: string,
  channel: RTCDataChannel,
  signal: AbortSignal,
) {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 216;
  const context = canvas.getContext("2d", { alpha: false });
  let last = 0;
  let encoding = false;
  const timer = setInterval(async () => {
    const frame = picture;
    if (
      !context ||
      !frame ||
      frame.gameId !== gameId ||
      frame.at === last ||
      Date.now() - frame.at > 1000 ||
      encoding ||
      channel.readyState !== "open" ||
      channel.bufferedAmount > 0
    )
      return;
    last = frame.at;
    encoding = true;
    try {
      context.drawImage(frame.image, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.5),
      );
      if (!jpeg || jpeg.size > maxFrameBytes) return;
      const packet = packPreview(
        frame.at,
        await jpeg.arrayBuffer(),
        channel.protocol === indexedPreviewProtocol
          ? outputIndex(gameId)
          : undefined,
      );
      if (
        !signal.aborted &&
        channel.readyState === "open" &&
        Date.now() - frame.at < 500
      )
        channel.send(packet);
    } catch {
      /* The next decoded frame can replace one retired during encoding. */
    } finally {
      encoding = false;
    }
  }, 100);
  const stop = () => clearInterval(timer);
  signal.addEventListener("abort", stop, { once: true });
  channel.addEventListener("close", stop, { once: true });
}

export function createPreviewBuffer(
  requestConnection?: (restart?: boolean) => void,
) {
  let frames: PreviewFrame[] = [];
  let bytes = 0;
  let receivedAt = -Infinity;
  let receivedWall = -Infinity;
  let decoded = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let accessError: Error | undefined;
  const changes = new EventTarget();
  // On iOS the monotonic clock can stop while Safari is suspended.
  const ageMs = () =>
    Math.max(performance.now() - receivedAt, Date.now() - receivedWall);
  const playable = () =>
    decoded && frames.length >= 2 && ageMs() < previewHistoryMs;
  function updateAge() {
    const age = ageMs();
    if (age >= previewHistoryMs) return clear();
    changes.dispatchEvent(new Event("change"));
    const next = age < previewFreshMs ? previewFreshMs : previewHistoryMs;
    expiry = setTimeout(updateAge, Math.ceil(next - age));
  }
  function clear(error?: Error) {
    clearTimeout(expiry);
    expiry = undefined;
    frames = [];
    bytes = 0;
    receivedAt = -Infinity;
    decoded = false;
    accessError = error;
    changes.dispatchEvent(new Event("change"));
  }
  return {
    clear,
    requestConnection,
    ageMs,
    playable,
    fresh: () => playable() && ageMs() < previewFreshMs,
    subscribe(listener: () => void) {
      changes.addEventListener("change", listener);
      return () => changes.removeEventListener("change", listener);
    },
    confirmDecoded: () => {
      if (decoded) return;
      decoded = true;
      changes.dispatchEvent(new Event("change"));
    },
    snapshot: () => frames.slice(),
    // Freeze local footage on open. A refresh can wait for a newer Studio timestamp.
    flagFrames(signal: AbortSignal, newerThan = -Infinity) {
      return new Promise<PreviewFrame[]>((resolve, reject) => {
        function cleanup() {
          changes.removeEventListener("change", check);
          signal.removeEventListener("abort", check);
        }
        function check() {
          if (signal.aborted || accessError) {
            cleanup();
            reject(signal.aborted ? signal.reason : accessError);
          } else if (playable() && frames[frames.length - 1].at > newerThan) {
            cleanup();
            resolve(frames.slice());
          }
        }
        changes.addEventListener("change", check);
        signal.addEventListener("abort", check, { once: true });
        check();
        if (!signal.aborted && !accessError && !playable())
          requestConnection?.();
      });
    },
    append(data: ArrayBuffer, output?: OutputIndex) {
      if (
        !(data instanceof ArrayBuffer) ||
        data.byteLength < 12 ||
        data.byteLength > maxFrameBytes + 8
      )
        return false;
      const view = new DataView(data);
      const at = view.getFloat64(0);
      if (
        !Number.isSafeInteger(at) ||
        at <= 0 ||
        at > 8.64e15 ||
        view.getUint16(8) !== 0xffd8 ||
        view.getUint16(data.byteLength - 2) !== 0xffd9
      )
        return false;
      if (ageMs() >= previewHistoryMs && frames.length) {
        frames = [];
        bytes = 0;
      }
      const last = frames.at(-1);
      if (last && at <= last.at) return false;
      // Use differences, never assume the two devices agree on UTC. An
      // increasing Studio timestamp can still be a queue of old pictures.
      const lag =
        last && ageMs() < 30000
          ? Math.max(0, performance.now() - receivedAt - (at - last.at))
          : 0;
      if (lag > 1500) return false;
      const jpeg = new Blob([data.slice(8)], { type: "image/jpeg" });
      frames.push({ at, jpeg, output });
      bytes += jpeg.size;
      while (
        frames.length > 1 &&
        (at - frames[0].at > previewHistoryMs ||
          bytes > 24 * 1024 * 1024 ||
          frames.length > 1250)
      )
        bytes -= frames.shift()!.jpeg.size;
      if (ageMs() >= previewFreshMs) {
        clearTimeout(expiry);
        expiry = undefined;
      }
      receivedAt = performance.now() - lag;
      receivedWall = Date.now() - lag;
      expiry ??= setTimeout(updateAge, previewFreshMs - lag);
      accessError = undefined;
      changes.dispatchEvent(new Event("change"));
      return true;
    },
  };
}
