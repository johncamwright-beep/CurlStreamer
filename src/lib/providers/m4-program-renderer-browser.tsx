"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { ProgramPresentation } from "@/components/ProgramPresentation";
import { createRoot } from "react-dom/client";
import {
  ProgramCanvas,
  type ProgramCameraRole,
} from "@/components/ProgramCanvas";
import type { PrivateProgramGame } from "@/lib/game-projection";
import type { DirectMetrics } from "./direct-peer";
import { connectM4ProgramCamera } from "./m4-program-camera";
import { M4ProgramAudio } from "./m4-program-audio-browser";
import { ProgramDelayedVideo } from "@/components/ProgramDelayedVideo";
import { programSyncDelays } from "../program-sync";
import {
  StudioTransportUnavailable,
  isTemporaryStudioStatus,
} from "./studio-transport-error";
import {
  connectionFailureReason,
  type ConnectionDiagnosticInput,
} from "./connection-diagnostics";

function log(event: ConnectionDiagnosticInput) {
  void request(
    "/camera",
    { action: "diagnostic", event },
    AbortSignal.timeout(2_000),
  ).catch(() => undefined);
}

import {
  CameraConnectionCoordinator,
  ConnectionFailure,
} from "./camera-connection-coordinator";

import { z } from "zod";
import {
  m4CameraInputSnapshotSchema,
  type M4CameraInputSnapshot,
} from "../m4-camera-input";
import { M4IpCameraTransport } from "./m4-ip-camera-browser";
import {
  m4RendererInstance,
  startM4RendererHeartbeat,
} from "./m4-renderer-health-browser";

import {
  landscapeCameraAspect,
  portraitCameraAspect,
  splitCameraAspect,
  retainedCameraAspect,
} from "../program-camera-layout";

type CameraState = {
  sourceIdentity?: string;
  aspect?: number;
  canvas?: HTMLCanvasElement;
  stream?: MediaStream;
  audio?: MediaStream;
  metrics?: DirectMetrics;
  message: string;
};

const roles: ProgramCameraRole[] = ["camera-home", "camera-away"];

async function request(
  path: string,
  body: unknown | undefined,
  signal: AbortSignal,
) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (isTemporaryStudioStatus(response.status) && !response.redirected)
    throw new StudioTransportUnavailable();
  if ([401, 403, 410].includes(response.status) || response.redirected)
    throw new ConnectionFailure("authority_rejected", false);
  if (!response.ok || response.redirected)
    throw new Error("program_unavailable");
  return response.json() as Promise<unknown>;
}

function CameraVideo({
  state,
  onAspect,
  zoom = 1,
  pan = 0,
  portraitAspect,
  delayMs = 0,
}: {
  state: CameraState;
  onAspect: (aspect: number) => void;
  zoom?: number;
  pan?: number;
  portraitAspect?: number;
  delayMs?: number;
}) {
  const canvasHost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const canvas = state.canvas;
    const host = canvasHost.current;
    if (!canvas || !host) return;
    canvas.className = "portrait-camera-video";
    canvas.style.objectFit = "contain";
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "IP camera");
    host.appendChild(canvas);
    return () => {
      if (canvas.parentElement === host) canvas.remove();
    };
  }, [state.canvas]);
  useEffect(() => {
    // Zoom only the IP picture. Its original aspect still determines layout;
    // the scoreboard, sponsors and phone hardware zoom remain independent.
    const canvas = state.canvas;
    if (!canvas) return;
    const position = (1 + Math.max(-1, Math.min(1, pan))) / 2;
    canvas.style.transformOrigin = `${position * 100}% 50%`;
    canvas.style.objectPosition = `${position * 100}% 50%`;
    if (zoom < 1) {
      // Size the complete image before the slot clips it. Scaling a canvas
      // that is already portrait-cropped cannot reveal the sides of the rings.
      const aspect = state.aspect ?? canvas.width / canvas.height;
      const ratio = portraitAspect && aspect > 1 ? aspect / portraitAspect : 1;
      const width = zoom * Math.max(1, ratio);
      const height = zoom * Math.max(1, 1 / ratio);
      canvas.style.width = `${width * 100}%`;
      canvas.style.height = `${height * 100}%`;
      canvas.style.left = `${(1 - width) * (width > 1 ? position : 0.5) * 100}%`;
      canvas.style.top = `${(1 - height) * 50}%`;
      canvas.style.transform = "";
    } else {
      canvas.style.width = "";
      canvas.style.height = "";
      canvas.style.left = "";
      canvas.style.top = "";
      canvas.style.transform = zoom === 1 ? "" : `scale(${zoom})`;
    }
  }, [state.canvas, state.aspect, zoom, pan, portraitAspect]);
  return (
    <>
      {state.canvas ? (
        <div
          ref={canvasHost}
          style={{
            position: "absolute",
            inset: 0,
            overflow: "hidden",
            background: "#000",
          }}
        />
      ) : (
        <ProgramDelayedVideo
          stream={state.stream}
          delayMs={delayMs}
          onAspect={onAspect}
        />
      )}
      {!state.stream && !state.canvas && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            display: "grid",
            placeContent: "center",
            textAlign: "center",
            padding: 32,
            background: "#122332",
            color: "#b8c7d4",
            fontSize: 28,
          }}
        >
          <p>Camera not connected</p>
          <p style={{ fontSize: 20, marginTop: 12 }}>
            Connect this camera from the game screen.
          </p>
        </div>
      )}
    </>
  );
}

function PhoneCameraTransport({
  role,
  sourceGeneration,
  onChange,
}: {
  role: ProgramCameraRole;
  sourceGeneration: number;
  onChange: (role: ProgramCameraRole, state: CameraState) => void;
}) {
  const [cameras, setCameras] = useState<
    Record<ProgramCameraRole, CameraState>
  >({
    "camera-home": { message: "Connecting Camera 1…" },
    "camera-away": { message: "Connecting Camera 2…" },
  });
  useEffect(
    () =>
      onChange(role, {
        ...cameras[role],
        sourceIdentity: `phone:${sourceGeneration}`,
      }),
    [cameras, role, sourceGeneration, onChange],
  );
  useEffect(() => {
    const lifetime = new AbortController();
    const owners = [role].map((role) => {
      let sampleAt = 0;
      let observationFlight = false;
      return new CameraConnectionCoordinator({
        connect: async (attempt) => {
          attempt.phase("waiting-studio");
          try {
            return await connectM4ProgramCamera({
              role,
              request,
              signal: attempt.signal,
              onVideo: (stream) => {
                if (!attempt.current()) return;
                log({ layer: "media", code: "ready", role });
                setCameras((current) => ({
                  ...current,
                  [role]: { ...current[role], stream },
                }));
              },
              onAudio: (audio) => {
                if (attempt.current())
                  setCameras((current) => ({
                    ...current,
                    [role]: { ...current[role], audio },
                  }));
              },
              onMetrics: (metrics) => {
                if (!attempt.current()) return;
                attempt.phase(metrics.direct ? "streaming" : "negotiating");
                if (Date.now() - sampleAt >= 15_000) {
                  sampleAt = Date.now();
                  log({
                    layer: "media",
                    code: "sample",
                    role,
                    direct: metrics.direct,
                    connection: metrics.connectionState,
                    ice: metrics.iceConnectionState,
                    frames: metrics.framesDecoded,
                    bytes: metrics.bytesReceived,
                  });
                }
                if (!observationFlight) {
                  observationFlight = true;
                  const deadline = new AbortController();
                  const timer = setTimeout(() => deadline.abort(), 5000);
                  void request(
                    "/camera",
                    {
                      action: "observe",
                      rendererInstance: m4RendererInstance(),
                      cameraRole: role,
                      frames: metrics.framesDecoded,
                      verified: metrics.direct,
                      sourceGeneration,
                    },
                    AbortSignal.any([attempt.signal, deadline.signal]),
                  )
                    .catch(() => undefined)
                    .finally(() => {
                      clearTimeout(timer);
                      observationFlight = false;
                    });
                }
                setCameras((current) =>
                  current[role].metrics?.direct === metrics.direct
                    ? current
                    : { ...current, [role]: { ...current[role], metrics } },
                );
              },
              onStop: (message, failure) => {
                if (!attempt.current()) return;
                const reason =
                  failure ??
                  new ConnectionFailure(connectionFailureReason(message), true);
                log({ layer: "peer", code: reason.code, role });
                attempt.fail(reason);
              },
            });
          } catch (cause) {
            if (cause instanceof ConnectionFailure) throw cause;
            throw new ConnectionFailure(
              cause instanceof StudioTransportUnavailable
                ? "network_unavailable"
                : "studio_stale",
              true,
            );
          }
        },
        release: () => {
          if (!lifetime.signal.aborted)
            setCameras((current) => ({
              ...current,
              [role]: { message: "Waiting for camera…" },
            }));
        },
        onState: (state) => {
          if (lifetime.signal.aborted) return;
          const message =
            state.phase === "streaming"
              ? "Verified direct camera"
              : state.phase === "retrying"
                ? "Reconnecting camera…"
                : state.phase === "blocked"
                  ? "Camera access ended. Reconnect from the scoring screen."
                  : state.phase === "negotiating"
                    ? "Verifying direct path…"
                    : "Waiting for camera…";
          log({
            layer: "session",
            code:
              state.phase === "retrying"
                ? "retry"
                : state.phase === "streaming"
                  ? "ready"
                  : state.phase === "blocked"
                    ? "authority_rejected"
                    : "started",
            role,
            attempt: state.attempt,
            ...(state.retryInMs === undefined
              ? {}
              : { durationMs: state.retryInMs }),
          });
          setCameras((current) =>
            current[role].message === message
              ? current
              : { ...current, [role]: { ...current[role], message } },
          );
        },
      });
    });
    owners.forEach((owner) => void owner.start());
    return () => {
      lifetime.abort();
      owners.forEach((owner) => owner.close());
    };
  }, [role, sourceGeneration]);
  return null;
}

function ProgramRenderer() {
  useEffect(
    () =>
      startM4RendererHeartbeat((body, signal) =>
        request("/renderer-health", body, signal),
      ),
    [],
  );
  const [game, setGame] = useState<PrivateProgramGame>();
  const [programMessage, setProgramMessage] = useState("Loading program…");
  const [cameras, setCameras] = useState<
    Record<ProgramCameraRole, CameraState>
  >({
    "camera-home": { message: "Connecting Camera 1…" },
    "camera-away": { message: "Connecting Camera 2…" },
  });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const attempt = new AbortController();
      deadline = setTimeout(() => attempt.abort(), 3000);
      try {
        const value = (await request(
          "/program",
          undefined,
          AbortSignal.any([controller.signal, attempt.signal]),
        )) as {
          game?: PrivateProgramGame;
        };
        if (!value.game || controller.signal.aborted) throw new Error();
        setGame(value.game);
        setProgramMessage("Local program ready");
        timer = setTimeout(() => void poll(), 1000);
      } catch {
        if (!controller.signal.aborted) {
          setProgramMessage("Reconnecting to Studio…");
          timer = setTimeout(() => void poll(), 2000);
        }
      } finally {
        clearTimeout(deadline);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(deadline);
    };
  }, []);

  const [sources, setSources] =
    useState<Record<ProgramCameraRole, M4CameraInputSnapshot>>();
  const onCameraChange = useCallback(
    (role: ProgramCameraRole, state: CameraState) => {
      setCameras((current) => ({
        ...current,
        [role]: {
          ...state,
          aspect: retainedCameraAspect(current[role], state),
        },
      }));
    },
    [],
  );
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const schema = z
      .object({
        cameras: z
          .object({
            "camera-home": m4CameraInputSnapshotSchema,
            "camera-away": m4CameraInputSnapshotSchema,
          })
          .strict(),
      })
      .strict();
    const poll = async () => {
      const attempt = new AbortController();
      deadline = setTimeout(() => attempt.abort(), 3000);
      try {
        const value = schema.parse(
          await request(
            "/camera-inputs",
            undefined,
            AbortSignal.any([controller.signal, attempt.signal]),
          ),
        );
        if (!controller.signal.aborted)
          setSources((previous) =>
            previous &&
            roles.every(
              (role) =>
                previous[role].kind === value.cameras[role].kind &&
                previous[role].generation === value.cameras[role].generation &&
                (previous[role].zoom ?? 1) === (value.cameras[role].zoom ?? 1),
            )
              ? previous
              : value.cameras,
          );
      } catch {
        /* A missed metadata poll does not tear down a working camera. */
      } finally {
        clearTimeout(deadline);
        if (!controller.signal.aborted)
          timer = setTimeout(() => void poll(), 1000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(deadline);
    };
  }, []);

  if (!game)
    return (
      <>
        <ProgramPresentation />
        <main className="program-loading" role="status">
          {programMessage}
        </main>
      </>
    );

  const verified = roles.filter(
    (role) => cameras[role].metrics?.direct || cameras[role].canvas,
  ).length;
  const sync = programSyncDelays(game.programAudioDelayMs);
  return (
    <>
      <ProgramPresentation />
      <M4ProgramAudio
        game={game}
        sources={sources}
        phoneStreams={{
          "camera-home": cameras["camera-home"].audio,
          "camera-away": cameras["camera-away"].audio,
        }}
      />
      {sources &&
        roles.map((role) =>
          sources[role].kind !== "phone" ? (
            <M4IpCameraTransport
              key={role + sources[role].kind + sources[role].generation}
              role={role}
              generation={sources[role].generation}
              sourceIdentity={
                sources[role].kind + ":" + sources[role].generation
              }
              diagnostic={log}
              delayMs={sync.cameraDelayMs}
              onChange={onCameraChange}
            />
          ) : (
            <PhoneCameraTransport
              key={role + sources[role].kind + sources[role].generation}
              role={role}
              sourceGeneration={sources[role].generation}
              onChange={onCameraChange}
            />
          ),
        )}
      <ProgramCanvas
        celebrationAudio
        celebrationDiagnostic={log}
        game={game}
        cameraAspects={Object.fromEntries(
          roles.map((role) => [
            role,
            cameras[role].aspect ??
              (sources?.[role].kind && sources[role].kind !== "phone"
                ? landscapeCameraAspect
                : portraitCameraAspect),
          ]),
        )}
        renderCamera={(role) => (
          <CameraVideo
            state={cameras[role]}
            delayMs={sync.cameraDelayMs}
            portraitAspect={
              game.programCameraMode === "portrait"
                ? game.layout === "split"
                  ? splitCameraAspect
                  : portraitCameraAspect
                : undefined
            }
            pan={
              game.programCameraMode === "portrait"
                ? (game.cameraPan?.[role] ?? 0)
                : 0
            }
            zoom={
              sources?.[role].kind !== "phone" &&
              cameras[role].sourceIdentity ===
                `${sources?.[role].kind}:${sources?.[role].generation}`
                ? (sources?.[role].zoom ?? 1)
                : 1
            }
            onAspect={(aspect) =>
              setCameras((current) =>
                current[role].aspect === aspect
                  ? current
                  : { ...current, [role]: { ...current[role], aspect } },
              )
            }
          />
        )}
        statusLabel={game.broadcast === "live" ? "LIVE" : programMessage}
        audioStatus={`${verified}/2 cameras receiving`}
      />
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("program_root_unavailable");
createRoot(root).render(<ProgramRenderer />);
