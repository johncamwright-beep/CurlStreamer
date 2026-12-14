import { afterEach, expect, it, vi } from "vitest";
import { createPreviewBuffer } from "./rolling-preview";

function frame(at: number) {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setFloat64(0, at);
  bytes.set([0xff, 0xd8, 0xff, 0xd9], 8);
  return bytes.buffer;
}

afterEach(() => vi.restoreAllMocks());

it("opening a cold flag picker requests a connection while a warm picker reuses its frames", async () => {
  const requestConnection = vi.fn();
  const buffer = createPreviewBuffer(requestConnection);
  const signal = new AbortController().signal;
  const waiting = buffer.flagFrames(signal);
  expect(requestConnection).toHaveBeenCalledTimes(1);
  buffer.append(frame(1000));
  buffer.append(frame(1200));
  buffer.confirmDecoded();
  expect(await waiting).toHaveLength(2);
  expect(await buffer.flagFrames(signal)).toHaveLength(2);
  buffer.clear(Error("Access denied"));
  await expect(buffer.flagFrames(signal)).rejects.toThrow("Access denied");
  expect(requestConnection).toHaveBeenCalledTimes(1);
});

it("opens cached flag frames during a gap and refreshes only when a newer frame arrives", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const buffer = createPreviewBuffer();
  const { signal } = new AbortController();
  const first = buffer.flagFrames(signal);
  buffer.append(frame(1000));
  buffer.append(frame(1200));
  buffer.confirmDecoded();
  const initial = await first;
  clock.mockReturnValue(6000);
  expect(buffer.playable()).toBe(true);
  expect(buffer.fresh()).toBe(false);
  expect(await buffer.flagFrames(signal)).toEqual(initial);
  const refreshed = buffer.flagFrames(signal, 1200);
  buffer.append(frame(7200));
  expect((await refreshed).map((item) => item.at)).toEqual([1000, 1200, 7200]);
  expect(initial).toHaveLength(2);
});

it("discards expired frames and releases pending selections on cancellation or denied access", async () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const buffer = createPreviewBuffer();
  buffer.append(frame(1000));
  buffer.append(frame(1200));
  buffer.confirmDecoded();
  clock.mockReturnValue(120_001);
  const controller = new AbortController();
  const old = buffer.flagFrames(controller.signal);
  controller.abort();
  await expect(old).rejects.toMatchObject({ name: "AbortError" });
  const denied = buffer.flagFrames(new AbortController().signal);
  buffer.clear(new Error("Access denied"));
  await expect(denied).rejects.toThrow("Access denied");
  expect(buffer.snapshot()).toEqual([]);
});

it("does not turn the dot green for a delayed burst queued before a disconnect", () => {
  const clock = vi.spyOn(performance, "now").mockReturnValue(0);
  const buffer = createPreviewBuffer();
  buffer.append(frame(10000));
  buffer.append(frame(10100));
  buffer.confirmDecoded();
  clock.mockReturnValue(6000);
  expect(buffer.fresh()).toBe(false);
  expect(buffer.append(frame(10200))).toBe(false);
  expect(buffer.fresh()).toBe(false);
  expect(buffer.append(frame(16050))).toBe(true);
  expect(buffer.fresh()).toBe(true);
  buffer.clear();
});
