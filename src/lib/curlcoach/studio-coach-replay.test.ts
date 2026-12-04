import { afterEach, expect, it, vi } from "vitest";
import { studioCoachReplay } from "./studio-coach-replay";

afterEach(() => vi.unstubAllGlobals());

it("refuses a foreign actor, local chooser conflicts and a selection made before a broadcast pause", async () => {
  const gameId = crypto.randomUUID();
  const clipId = crypto.randomUUID();
  const events = new EventTarget();
  const lifetime = new AbortController();
  let ready = false,
    localOpen = false;
  const publish = (presentation = "live") =>
    events.dispatchEvent(
      new CustomEvent("studio-session-status", {
        detail: {
          active: true,
          busy: false,
          gameId,
          title: "Fixture",
          presentation,
          streaming: "armed",
          live: true,
          outputActive: true,
          canHoldStream: true,
          replay: {
            state: ready ? 3 : 1,
            clipId: ready ? clipId : null,
            durationMs: 62000,
            availableMs: 60000,
          },
        },
      }),
    );
  const command = vi.fn(({ type, nonce, action }) => {
    if (type === "studio-session-observe") return publish();
    if (action === "capture") {
      ready = true;
      publish();
    }
    events.dispatchEvent(
      new CustomEvent("studio-replay-result", {
        detail: { gameId, nonce, ok: true },
      }),
    );
  });
  vi.stubGlobal(
    "window",
    Object.assign(events, { chrome: { webview: { postMessage: command } } }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(new Uint8Array([1, 2]), {
          headers: { "content-type": "video/mp4", "content-length": "2" },
        }),
    ),
  );
  const replay = studioCoachReplay(gameId, lifetime.signal, () => localOpen);
  try {
    const clip = await replay.capture("coach-one", lifetime.signal);
    expect(clip.timing).toMatchObject({
      minimum: 2,
      duration: 62,
      replayId: clipId,
    });
    const start = { clipId, startMs: 4250 };
    expect(await replay.play("coach-two", start)).toBe(false);
    expect(await replay.play("coach-one", { ...start, startMs: 100 })).toBe(
      false,
    );
    expect(
      await replay.play("coach-one", { ...start, endMs: start.startMs }),
    ).toBe(false);
    expect(await replay.play("coach-one", { ...start, endMs: 63000 })).toBe(
      false,
    );
    localOpen = true;
    expect(await replay.play("coach-one", start)).toBe(false);
    localOpen = false;
    publish("hold");
    publish("live");
    expect(await replay.play("coach-one", start)).toBe(false);
    expect(
      command.mock.calls.some(([message]) => message.action === "play"),
    ).toBe(false);
  } finally {
    lifetime.abort();
  }
});
