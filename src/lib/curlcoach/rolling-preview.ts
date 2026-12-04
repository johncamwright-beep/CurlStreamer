/** One bounded, in-memory preview per visible chart. Times come from Studio's clock. */
export type PreviewFrame = { at: number; jpeg: Blob };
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
  canvas.width = 480;
  canvas.height = 270;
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
      channel.bufferedAmount > maxFrameBytes
    )
      return;
    last = frame.at;
    encoding = true;
    try {
      context.drawImage(frame.image, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.65),
      );
      if (!jpeg || jpeg.size > maxFrameBytes) return;
      const bytes = new Uint8Array(8 + jpeg.size);
      new DataView(bytes.buffer).setFloat64(0, frame.at);
      bytes.set(new Uint8Array(await jpeg.arrayBuffer()), 8);
      if (!signal.aborted && channel.readyState === "open")
        channel.send(bytes.buffer);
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
  let decoded = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let accessError: Error | undefined;
  const changes = new EventTarget();
  const ageMs = () => performance.now() - receivedAt;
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
    append(data: ArrayBuffer) {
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
      const jpeg = new Blob([data.slice(8)], { type: "image/jpeg" });
      frames.push({ at, jpeg });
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
      receivedAt = performance.now();
      expiry ??= setTimeout(updateAge, previewFreshMs);
      accessError = undefined;
      changes.dispatchEvent(new Event("change"));
      return true;
    },
  };
}
