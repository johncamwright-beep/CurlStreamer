import { z } from "zod";
import { organizerAccessToken } from "@/lib/access-session";
import { studioSessionBridge } from "@/lib/studio-session";
import {
  outputIndexSchema,
  outputIndex,
  type OutputIndex,
} from "./output-index";
import {
  streamProgramPictures,
  indexedPreviewProtocol,
  unpackPreview,
} from "./rolling-preview";
import {
  maxReplayBytes,
  replaySelection,
  studioCoachReplay,
} from "./studio-coach-replay";

const maxClipSize = 40 * 1024 * 1024;
const method = "shot-flag-clip-v1";
const playMethod = "coach-play-replay-v1";
const previewMethod = "coach-rolling-preview-v1";
const prepareMethod = "coach-prepare-replay-v1";
const missingStudio =
  "Studio isn’t sharing video for this game. Check the game open in Studio.";
export class ClipAccessError extends Error {}
const localNetworkError =
  "Could not reach Studio video. Keep this game open in Studio and connect to the same Wi-Fi.";
const timingSchema = z.object({
  output: outputIndexSchema.optional(),
  capturedAt: z.iso.datetime({ offset: true }),
  duration: z.number().positive().max(125),
  minimum: z.number().nonnegative().max(125),
});
const clipHeaderSchema = timingSchema.extend({
  size: z.number().int().positive().max(maxReplayBytes),
  replayId: z.uuid().optional(),
});
const nativeReceiptSchema = z.object({
  gameId: z.uuid(),
  nonce: z.uuid(),
  ok: z.boolean(),
  clipId: z.uuid().optional(),
  capturedAt: z.string().optional(),
  duration: z.number().optional(),
  minimum: z.number().optional(),
  error: z.string().max(300).optional(),
});
const participantSchema = z.object({
  role: z.enum(["studio", "coach", "replay"]),
  replayActor: z.uuid().optional(),
  gameId: z.uuid(),
  expiresAt: z.number().int().positive(),
});
const grantSchema = z.object({
  url: z.url().refine((value) => value.startsWith("wss://")),
  token: z.string().min(1).max(8192),
});
type Clip = z.infer<typeof timingSchema> & { video: Blob; replayId?: string };

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort", cancel, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

async function signalRoom(
  gameId: string,
  role: "studio" | "coach" | "replay",
  signal: AbortSignal,
) {
  const token =
    role === "studio" ? organizerAccessToken(localStorage, gameId) : undefined;
  const response = await fetch("/api/curlcoach/clip-relay", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ gameId, role }),
    cache: "no-store",
    signal,
  });
  if (response.status === 403)
    throw new ClipAccessError(
      role === "replay"
        ? "Replay needs Shot Tracker and broadcast access to this active game."
        : "Choose the active Studio game and sign in with Shot Tracker access.",
    );
  if (!response.ok)
    throw Error(
      "The Studio connection service is unavailable. Try again shortly.",
    );
  const { url, token: roomToken } = grantSchema.parse(await response.json());
  const { Room, RoomEvent, RpcError } = await import("livekit-client");
  signal.throwIfAborted();
  const room = new Room();
  try {
    await abortable(
      room.connect(url, roomToken, { autoSubscribe: false }),
      signal,
    );
    return { room, RoomEvent, RpcError };
  } catch (error) {
    await room.disconnect();
    throw error;
  }
}

// Signal over the authorized room, then exchange bytes over a separate DTLS
// connection. This peer has no STUN/TURN service or media tracks.
function lanDescription(sdp: string) {
  if (!sdp || sdp.length > 12000) throw Error(localNetworkError);
  const lines = sdp.split(/\r?\n/);
  if (
    lines.filter((line) => line.startsWith("m=")).length !== 1 ||
    !lines.some((line) =>
      /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(line),
    )
  )
    throw Error(localNetworkError);
  return lines
    .filter((line) => {
      if (!line.startsWith("a=candidate:")) return true;
      const fields = line.split(/\s+/);
      const address = fields[4] ?? "";
      return (
        fields[7] === "host" &&
        /^(?:[a-z0-9-]+\.local$|(?:10|127)\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|(?:fc|fd|fe[89ab])[0-9a-f]*:|::1$)/i.test(
          address,
        )
      );
    })
    .join("\r\n");
}

async function localDescription(
  peer: RTCPeerConnection,
  kind: "offer" | "answer",
  signal: AbortSignal,
  studioAddresses: readonly string[] = [],
) {
  const candidates = new Set<string>();
  const gather = ({ candidate }: RTCPeerConnectionIceEvent) => {
    if (candidate?.candidate) candidates.add(`a=${candidate.candidate}`);
  };
  peer.addEventListener("icecandidate", gather);
  try {
    await peer.setLocalDescription(
      kind === "offer" ? await peer.createOffer() : await peer.createAnswer(),
    );
    if (!signal.aborted && peer.iceGatheringState !== "complete") {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          peer.removeEventListener("icegatheringstatechange", change);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const change = () => {
          if (peer.iceGatheringState === "complete") finish();
        };
        const timer = setTimeout(finish, 3500);
        peer.addEventListener("icegatheringstatechange", change);
        signal.addEventListener("abort", finish, { once: true });
      });
    }
    signal.throwIfAborted();
    const sdp = peer.localDescription?.sdp ?? "";
    const lines = sdp.trimEnd().split(/\r?\n/);
    // Some engines report mDNS addresses as events without updating the SDP.
    const extra = [...candidates].filter((line) => !lines.includes(line));
    // A phone may not resolve Windows mDNS on a dual-adapter PC. Offer the
    // actual local Studio interfaces for those same host ports as alternatives.
    for (const line of [...new Set([...lines, ...extra])]) {
      const fields = line.split(/\s+/);
      if (
        !line.startsWith("a=candidate:") ||
        fields[7] !== "host" ||
        fields[2]?.toLowerCase() !== "udp" ||
        !fields[4]?.endsWith(".local")
      )
        continue;
      for (const address of studioAddresses.slice(0, 8)) {
        if (
          !z.ipv4().safeParse(address).success ||
          !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address)
        )
          continue;
        const alternative = [...fields];
        alternative[4] = address;
        // An ICE foundation is limited to 32 ice-chars.
        alternative[0] = "a=candidate:" + (900000000 + extra.length);
        extra.push(alternative.join(" "));
      }
    }
    const end = lines.indexOf("a=end-of-candidates");
    lines.splice(end < 0 ? lines.length : end, 0, ...extra);
    return lanDescription([...lines, ""].join("\r\n"));
  } finally {
    peer.removeEventListener("icecandidate", gather);
  }
}

function participantMetadata(metadata: string | undefined) {
  try {
    const result = participantSchema.safeParse(JSON.parse(metadata ?? ""));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function receiveClip(
  channel: RTCDataChannel,
  signal: AbortSignal,
  replay: boolean,
  progress?: (message: string) => void,
) {
  channel.binaryType = "arraybuffer";
  return abortable(
    new Promise<Clip>((resolve, reject) => {
      let header: z.infer<typeof clipHeaderSchema> | undefined;
      let size = 0;
      const parts: ArrayBuffer[] = [];
      let displayed = -1;
      channel.onopen = () => progress?.("Studio is preparing recent video…");
      channel.onclose = channel.onerror = () =>
        reject(Error(localNetworkError));
      channel.onmessage = ({ data }) => {
        try {
          if (data === "unavailable")
            throw Error(
              replay
                ? "Replay is unavailable. Check that the broadcast is live and try loading video again."
                : "Studio could not capture recent video. Try again when the cameras are ready.",
            );
          if (data === "done" && header && size === header.size) {
            resolve({
              ...header,
              video: new Blob(parts, { type: "video/mp4" }),
            });
            return;
          }
          if (!header && typeof data === "string" && data.length <= 2048) {
            header = clipHeaderSchema.parse(JSON.parse(data));
            if (
              header.minimum > header.duration ||
              replay !== !!header.replayId ||
              (!replay && header.size > maxClipSize)
            )
              throw Error(localNetworkError);
          } else if (
            header &&
            data instanceof ArrayBuffer &&
            data.byteLength > 0 &&
            data.byteLength <= 16 * 1024 &&
            size + data.byteLength <= header.size
          ) {
            size += data.byteLength;
            parts.push(data);
            const percent = Math.floor((100 * size) / header.size / 5) * 5;
            if (percent !== displayed) {
              displayed = percent;
              progress?.(`Receiving video · ${percent}%`);
            }
          } else throw Error(localNetworkError);
        } catch (error) {
          channel.close();
          reject(error);
        }
      };
    }),
    signal,
  );
}

export async function captureShotFlagClip(
  gameId: string,
  cancellation: AbortSignal,
  progress?: (message: string) => void,
): Promise<Clip> {
  return captureClip(gameId, cancellation, "coach", progress);
}
export async function captureCoachReplay(
  gameId: string,
  cancellation: AbortSignal,
  progress?: (message: string) => void,
): Promise<Clip> {
  return captureClip(gameId, cancellation, "replay", progress);
}
async function negotiate(
  room: Awaited<ReturnType<typeof signalRoom>>["room"],
  peer: RTCPeerConnection,
  gameId: string,
  rpc: string,
  signal: AbortSignal,
) {
  const identity = `studio-${gameId}`;
  const studio = participantMetadata(
    room.remoteParticipants.get(identity)?.metadata,
  );
  if (studio?.role !== "studio" || studio.gameId !== gameId)
    throw Error(missingStudio);
  const offer = await localDescription(peer, "offer", signal);
  const answer = await abortable(
    room.localParticipant.performRpc({
      destinationIdentity: identity,
      method: rpc,
      payload: offer,
      responseTimeout: 12_000,
    }),
    signal,
  ).catch((error: unknown) => {
    // Older Studio pages send LiveKit's generic handler error for refusals.
    if (error instanceof Error && "code" in error && error.code === 1500)
      throw Error(
        "Studio could not open the video connection. Check that the phone and Studio are on the same local network and retry.",
      );
    throw error;
  });
  await peer.setRemoteDescription({
    type: "answer",
    sdp: lanDescription(answer),
  });
}

function waitForChannel(channel: RTCDataChannel, signal: AbortSignal) {
  if (channel.readyState === "open") return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      channel.removeEventListener("open", opened);
      channel.removeEventListener("close", failed);
      signal.removeEventListener("abort", failed);
    };
    const opened = () => {
      cleanup();
      resolve();
    };
    const failed = () => {
      cleanup();
      reject(
        Error(
          "Studio answered, but the local video connection didn’t open. Check local network access on your phone and that both devices share the same router.",
        ),
      );
    };
    const timer = setTimeout(failed, 8500);
    channel.addEventListener("open", opened);
    channel.addEventListener("close", failed);
    signal.addEventListener("abort", failed);
    if (signal.aborted || channel.readyState === "closed") failed();
  });
}

export async function watchCoachPreview(
  gameId: string,
  signal: AbortSignal,
  receive: (data: ArrayBuffer, output?: OutputIndex) => void,
) {
  const { room, RoomEvent } = await signalRoom(
    gameId,
    "coach",
    AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  );
  const peer = new RTCPeerConnection({ iceServers: [] });
  try {
    // Each JPEG stands alone. A lost old picture must not hold up the newest one.
    const channel = peer.createDataChannel(previewMethod, {
      ordered: false,
      maxPacketLifeTime: 250,
      protocol: indexedPreviewProtocol,
    });
    channel.binaryType = "arraybuffer";
    channel.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer && data.byteLength <= 52 * 1024) {
        const picture = unpackPreview(data);
        if (picture) receive(picture.data, picture.output);
      }
    };
    const end = new Promise<void>((resolve) => {
      channel.onclose = () => resolve();
      room.once(RoomEvent.Disconnected, () => resolve());
    });
    await negotiate(room, peer, gameId, previewMethod, signal);
    await waitForChannel(channel, signal);
    await abortable(end, signal);
  } finally {
    peer.close();
    await room.disconnect();
  }
}

async function captureClip(
  gameId: string,
  cancellation: AbortSignal,
  role: "coach" | "replay",
  progress?: (message: string) => void,
): Promise<Clip> {
  if (typeof RTCPeerConnection === "undefined")
    throw Error(
      "This browser cannot open a direct connection to Studio video.",
    );
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(75_000)]);
  progress?.("Finding Studio for this game…");
  const { room } = await signalRoom(
    gameId,
    role,
    AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  );
  const peer = new RTCPeerConnection({ iceServers: [] });
  try {
    progress?.("Connecting to Studio video…");
    const channel = peer.createDataChannel(method);
    const clip = receiveClip(channel, signal, role === "replay", progress);
    void clip.catch(() => undefined);
    await negotiate(room, peer, gameId, method, signal);
    await waitForChannel(channel, signal);
    return await clip;
  } finally {
    peer.close();
    await room.disconnect();
  }
}

export async function sendCoachReplay(
  gameId: string,
  clipId: string,
  startMs: number,
  cancellation: AbortSignal,
  endMs?: number,
) {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(20000)]);
  const { room } = await signalRoom(gameId, "replay", signal);
  try {
    const identity = `studio-${gameId}`;
    const studio = participantMetadata(
      room.remoteParticipants.get(identity)?.metadata,
    );
    if (studio?.role !== "studio" || studio.gameId !== gameId)
      throw Error(localNetworkError);
    const result = await abortable(
      room.localParticipant.performRpc({
        destinationIdentity: identity,
        method: playMethod,
        payload: JSON.stringify(
          replaySelection.parse({ clipId, startMs, endMs }),
        ),
        responseTimeout: 12000,
      }),
      signal,
    ).catch(() => {
      throw Error(
        "Studio didn’t confirm playback. Check the stream before loading another replay.",
      );
    });
    if (result === "update-studio")
      throw Error("Update Studio to send a replay with an end point.");
    if (result !== "playing")
      throw Error(
        "Replay changed or the broadcast is unavailable. Load video again.",
      );
  } finally {
    await room.disconnect();
  }
}

export async function prepareCoachReplay(gameId: string, signal: AbortSignal) {
  const { room } = await signalRoom(gameId, "replay", signal);
  try {
    const identity = `studio-${gameId}`;
    if (
      participantMetadata(room.remoteParticipants.get(identity)?.metadata)
        ?.role !== "studio"
    )
      throw Error(missingStudio);
    const receipt = await abortable(
      room.localParticipant.performRpc({
        destinationIdentity: identity,
        method: prepareMethod,
        payload: "",
        responseTimeout: 24000,
      }),
      signal,
    );
    if (receipt === "unavailable")
      throw Error(
        "Studio can prepare a replay once the broadcast is live and its replay buffer is ready.",
      );
    return timingSchema
      .extend({ replayId: z.uuid() })
      .parse(JSON.parse(receipt));
  } finally {
    await room.disconnect();
  }
}

async function captureNativeClip(gameId: string, signal: AbortSignal) {
  const bridge = studioSessionBridge();
  if (!bridge) throw Error(localNetworkError);
  const nonce = crypto.randomUUID();
  const captureSignal = AbortSignal.any([signal, AbortSignal.timeout(22_000)]);
  const reply = await new Promise<z.infer<typeof nativeReceiptSchema>>(
    (resolve, reject) => {
      const clean = () => {
        window.removeEventListener("studio-coach-capture-result", receive);
        captureSignal.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        clean();
        reject(captureSignal.reason);
      };
      const receive = (event: Event) => {
        const parsed = nativeReceiptSchema.safeParse(
          (event as CustomEvent).detail,
        );
        if (
          !parsed.success ||
          parsed.data.gameId !== gameId ||
          parsed.data.nonce !== nonce
        )
          return;
        clean();
        resolve(parsed.data);
      };
      if (captureSignal.aborted) return cancel();
      window.addEventListener("studio-coach-capture-result", receive);
      captureSignal.addEventListener("abort", cancel, { once: true });
      try {
        bridge.postMessage({ type: "studio-coach-capture", gameId, nonce });
      } catch (error) {
        clean();
        reject(error);
      }
    },
  );
  if (!reply.ok || !reply.clipId) throw Error(reply.error ?? localNetworkError);
  const timing = timingSchema.parse({ ...reply, output: outputIndex(gameId) });
  const response = await fetch(
    `/__studio-coach-clip/${gameId}/${reply.clipId}`,
    {
      mode: "same-origin",
      cache: "no-store",
      signal: captureSignal,
    },
  );
  const size = Number(response.headers.get("content-length"));
  if (
    !response.ok ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > maxClipSize ||
    response.headers.get("content-type") !== "video/mp4"
  )
    throw Error(localNetworkError);
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== size) throw Error(localNetworkError);
  return { timing, bytes };
}

async function sendClip(
  channel: RTCDataChannel,
  capture: () => ReturnType<typeof captureNativeClip>,
  signal: AbortSignal,
) {
  const { timing, bytes } = await capture();
  signal.throwIfAborted();
  channel.bufferedAmountLowThreshold = 128 * 1024;
  const header = JSON.stringify({ ...timing, size: bytes.byteLength });
  channel.send(
    header.length <= 512
      ? header
      : JSON.stringify({
          ...timing,
          output: undefined,
          size: bytes.byteLength,
        }),
  );
  for (let offset = 0; offset < bytes.byteLength; offset += 16 * 1024) {
    signal.throwIfAborted();
    if (channel.bufferedAmount > 256 * 1024) {
      await new Promise<void>((resolve, reject) => {
        const clean = () => {
          channel.removeEventListener("bufferedamountlow", drained);
          channel.removeEventListener("close", cancelled);
          signal.removeEventListener("abort", cancelled);
        };
        const drained = () => {
          clean();
          resolve();
        };
        const cancelled = () => {
          clean();
          reject(Error(localNetworkError));
        };
        channel.addEventListener("bufferedamountlow", drained, { once: true });
        channel.addEventListener("close", cancelled, { once: true });
        signal.addEventListener("abort", cancelled, { once: true });
        if (signal.aborted || channel.readyState !== "open") cancelled();
      });
    }
    channel.send(bytes.slice(offset, offset + 16 * 1024));
  }
  channel.send("done");
}

/** Serve a single recent-video request at a time while its Studio game is open. */
export async function serveShotFlagClips(
  gameId: string,
  signal: AbortSignal,
  localReplayOpen = () => false,
  addresses: () => readonly string[] = () => [],
) {
  const { room, RoomEvent, RpcError } = await signalRoom(
    gameId,
    "studio",
    AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  );
  let activePeer: RTCPeerConnection | undefined;
  const connection = new AbortController();
  const lifetime = AbortSignal.any([signal, connection.signal]);
  const replay = studioCoachReplay(gameId, lifetime, localReplayOpen);
  async function readCaller(identity: string) {
    const read = () => room.remoteParticipants.get(identity)?.metadata;
    // Participant updates and RPCs travel separately during a room reconnect.
    // Wait briefly for the signed metadata before evaluating the usual grants.
    if (!read() && !lifetime.aborted) {
      await new Promise<void>((resolve) => {
        function finish() {
          clearTimeout(timer);
          room.off(RoomEvent.ParticipantConnected, changed);
          room.off(RoomEvent.ParticipantMetadataChanged, changed);
          lifetime.removeEventListener("abort", finish);
          resolve();
        }
        function changed() {
          if (read()) finish();
        }
        const timer = setTimeout(finish, 1800);
        room.on(RoomEvent.ParticipantConnected, changed);
        room.on(RoomEvent.ParticipantMetadataChanged, changed);
        lifetime.addEventListener("abort", finish, { once: true });
      });
    }
    return participantMetadata(read());
  }
  // Every request has a unique signaling identity. A phone leaving mid-offer
  // can disappear before it ever opens a channel or sends a close event.
  function trackPeer(
    peer: RTCPeerConnection,
    identity: string,
    duration: number,
    release: () => void,
  ) {
    const stopped = new AbortController();
    const deadline = AbortSignal.any([
      lifetime,
      stopped.signal,
      AbortSignal.timeout(Math.max(0, duration)),
    ]);
    const setupTimer = setTimeout(clean, 15_000);
    function departed(participant: { identity: string }) {
      if (participant.identity === identity) clean();
    }
    function clean() {
      if (stopped.signal.aborted) return;
      stopped.abort();
      clearTimeout(setupTimer);
      room.off(RoomEvent.ParticipantDisconnected, departed);
      deadline.removeEventListener("abort", clean);
      peer.onconnectionstatechange = null;
      peer.close();
      release();
    }
    room.on(RoomEvent.ParticipantDisconnected, departed);
    deadline.addEventListener("abort", clean, { once: true });
    peer.onconnectionstatechange = () => {
      if (
        peer.connectionState === "failed" ||
        peer.connectionState === "closed"
      )
        clean();
    };
    return { deadline, clean, opened: () => clearTimeout(setupTimer) };
  }
  async function answerOffer(
    peer: RTCPeerConnection,
    payload: string,
    request: ReturnType<typeof trackPeer>,
  ) {
    try {
      await peer.setRemoteDescription({
        type: "offer",
        sdp: lanDescription(payload),
      });
      return await localDescription(
        peer,
        "answer",
        request.deadline,
        addresses(),
      );
    } catch {
      request.clean();
      throw new RpcError(2003, localNetworkError);
    }
  }
  room.registerRpcMethod(prepareMethod, async ({ callerIdentity, payload }) => {
    const caller = await readCaller(callerIdentity);
    if (
      payload ||
      lifetime.aborted ||
      caller?.role !== "replay" ||
      caller.gameId !== gameId ||
      !caller.replayActor ||
      caller.expiresAt <= Date.now()
    )
      return "unavailable";
    try {
      return JSON.stringify(
        await replay.prepare(
          caller.replayActor,
          AbortSignal.any([
            lifetime,
            AbortSignal.timeout(caller.expiresAt - Date.now()),
          ]),
        ),
      );
    } catch {
      return "unavailable";
    }
  });
  const previewPeers = new Set<RTCPeerConnection>();
  room.registerRpcMethod(previewMethod, async ({ callerIdentity, payload }) => {
    const caller = await readCaller(callerIdentity);
    if (
      lifetime.aborted ||
      caller?.role !== "coach" ||
      caller.gameId !== gameId ||
      caller.expiresAt <= Date.now()
    )
      throw new RpcError(
        2001,
        "Studio could not verify this video request. Reopen the picker to reconnect.",
      );
    if (previewPeers.size >= 4)
      throw new RpcError(
        2002,
        "Studio is sharing its preview with four devices. Retry when a preview closes.",
      );
    const peer = new RTCPeerConnection({ iceServers: [] });
    previewPeers.add(peer);
    const request = trackPeer(
      peer,
      callerIdentity,
      Math.min(120000, caller.expiresAt - Date.now()),
      () => previewPeers.delete(peer),
    );
    const { clean, deadline } = request;
    let serving = false;
    peer.ondatachannel = ({ channel }) => {
      if (serving || channel.label !== previewMethod || deadline.aborted)
        return channel.close();
      serving = true;
      channel.onclose = clean;
      if (channel.readyState === "open") request.opened();
      else channel.onopen = request.opened;
      streamProgramPictures(gameId, channel, deadline);
    };
    return answerOffer(peer, payload, request);
  });
  room.registerRpcMethod(playMethod, async ({ callerIdentity, payload }) => {
    const caller = await readCaller(callerIdentity);
    if (
      lifetime.aborted ||
      caller?.role !== "replay" ||
      caller.gameId !== gameId ||
      !caller.replayActor ||
      caller.expiresAt <= Date.now() ||
      payload.length > 256
    )
      return "unavailable";
    const selection = replaySelection.safeParse(JSON.parse(payload));
    if (
      selection.success &&
      selection.data.endMs !== undefined &&
      !navigator.userAgent.includes("StudioReplayRange/1")
    )
      return "update-studio";
    return selection.success &&
      (await replay.play(caller.replayActor, selection.data))
      ? "playing"
      : "unavailable";
  });
  room.registerRpcMethod(method, async ({ callerIdentity, payload }) => {
    const caller = await readCaller(callerIdentity);
    if (
      lifetime.aborted ||
      !caller ||
      !(
        caller.role === "coach" ||
        (caller.role === "replay" && caller.replayActor)
      ) ||
      caller.gameId !== gameId ||
      caller.expiresAt <= Date.now()
    )
      throw new RpcError(
        2001,
        "Studio could not verify this video request. Reopen the picker to reconnect.",
      );
    if (activePeer)
      throw new RpcError(
        2002,
        "Studio is already sending a clip. Retry when that download finishes.",
      );
    const peer = new RTCPeerConnection({ iceServers: [] });
    activePeer = peer;
    let activeChannel: RTCDataChannel | undefined;
    let drainDeadline: ReturnType<typeof setTimeout> | undefined;
    const request = trackPeer(
      peer,
      callerIdentity,
      Math.min(75_000, caller.expiresAt - Date.now()),
      () => {
        clearTimeout(drainDeadline);
        if (activePeer === peer) activePeer = undefined;
      },
    );
    const { deadline, clean } = request;
    peer.ondatachannel = ({ channel }) => {
      if (activeChannel || channel.label !== method) return channel.close();
      activeChannel = channel;
      channel.onclose = clean;
      const send = () => {
        request.opened();
        if (deadline.aborted || caller.expiresAt <= Date.now()) return clean();
        void sendClip(
          channel,
          () =>
            caller.role === "replay"
              ? replay.capture(caller.replayActor!, deadline)
              : captureNativeClip(gameId, deadline),
          deadline,
        )
          .catch(() => {
            if (channel.readyState === "open") channel.send("unavailable");
          })
          .catch(clean)
          .finally(() => {
            if (activePeer === peer) drainDeadline = setTimeout(clean, 5000);
          });
      };
      if (channel.readyState === "open") send();
      else channel.onopen = send;
    };
    return answerOffer(peer, payload, request);
  });
  try {
    await abortable(
      new Promise<void>((resolve) =>
        room.once(RoomEvent.Disconnected, () => resolve()),
      ),
      signal,
    );
  } finally {
    connection.abort();
    activePeer?.close();
    await room.disconnect();
  }
}
