"use client";

import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react";
import { captureShotFlagClip } from "@/lib/curlcoach/shot-flag-clip";
import type { StandaloneShotContext } from "@/lib/curlcoach/standalone-review";
import RecentVideoPicker from "./RecentVideoPicker";
import type { PreviewBuffer } from "@/lib/curlcoach/rolling-preview";

type Audience = "" | "team" | "player";
type StartPoint = { time: number; selectedAt: string; capturedAt: string };
type FlagSaveResult = "none" | "saved" | "failed";
export type LocalFlagHandle = {
  saveSelectedFlag: () => Promise<FlagSaveResult>;
};
export default function LocalFlagCapture({
  gameId,
  players,
  defaultPlayerId,
  shotContext,
  onSaved,
  ref,
  buffer,
}: {
  gameId: string;
  players: readonly { id: string; name: string }[];
  defaultPlayerId: string;
  shotContext: StandaloneShotContext;
  onSaved: () => void;
  ref?: Ref<LocalFlagHandle>;
  buffer?: PreviewBuffer;
}) {
  const [flagging, setFlagging] = useState(false);
  const [audience, setAudience] = useState<Audience>("");
  const [playerId, setPlayerId] = useState("");
  const [note, setNote] = useState("");
  const [start, setStart] = useState<StartPoint | null>(null);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const [status, setStatus] = useState("");
  const saveRequest = useRef<{
    controller: AbortController;
    result: Promise<FlagSaveResult>;
  } | null>(null);
  const payload = useRef<string | null>(null);
  const player = players.find((member) => member.id === playerId);
  const canPick = audience === "team" || (audience === "player" && !!player);
  const canSave = locked || canPick;
  useEffect(() => () => saveRequest.current?.controller.abort(), []);

  function resetFlag() {
    setFlagging(false);
    setAudience("");
    setPlayerId("");
    setStart(null);
    setNote("");
    setLocked(false);
    payload.current = null;
  }

  function saveSelectedFlag(): Promise<FlagSaveResult> {
    if (saveRequest.current) return saveRequest.current.result;
    if (!start) return Promise.resolve("none");
    if (!audience || !canSave) {
      setStatus("Choose who the flag is for before saving it.");
      return Promise.resolve("failed");
    }
    const controller = new AbortController();
    setSaving(true);
    setLocked(true);
    setStatus("Saving flag…");
    payload.current ??= JSON.stringify({
      review: {
        version: 1,
        id: crypto.randomUUID(),
        gameId,
        audience,
        notes: note,
        selectedAt: start.selectedAt,
        capturedAt: start.capturedAt,
        timingEstimated: true,
        ...(audience === "team" && { shotContext }),
      },
      shotId: null,
      ...(audience === "player" ? { playerId } : {}),
      expectedRevision: 0,
    });
    const result = submitFlag(payload.current, controller);
    saveRequest.current = { controller, result };
    return result;
  }

  async function submitFlag(
    body: string,
    controller: AbortController,
  ): Promise<FlagSaveResult> {
    try {
      const response = await fetch("/api/curlcoach/local-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15_000),
        ]),
      });
      const receipt = await response.json().catch(() => null);
      if (controller.signal.aborted) return "failed";
      if (!response.ok || receipt?.saved !== true)
        throw Error("Could not save the flag. Try saving it again.");
      resetFlag();
      setStatus(
        `Flag saved for ${audience === "team" ? "the team" : player?.name}. Find it in Flagged shots.`,
      );
      onSaved();
      return "saved";
    } catch {
      if (!controller.signal.aborted)
        setStatus("Could not save the flag. Your selection and note are kept.");
      return "failed";
    } finally {
      if (saveRequest.current?.controller === controller) {
        saveRequest.current = null;
        if (!controller.signal.aborted) setSaving(false);
      }
    }
  }
  useImperativeHandle(ref, () => ({ saveSelectedFlag }));

  return (
    <section
      className="shot-flag-entry"
      aria-label="Video flag"
      data-standalone-flag
    >
      <label>
        Flag shot for review
        <select
          value={flagging ? "yes" : "no"}
          disabled={locked}
          onChange={(event) => {
            setStatus("");
            if (event.target.value === "yes") {
              setFlagging(true);
              setPlayerId(
                players.some((member) => member.id === defaultPlayerId)
                  ? defaultPlayerId
                  : "",
              );
            } else {
              resetFlag();
            }
          }}
        >
          <option value="no">No</option>
          <option value="yes">Yes</option>
        </select>
      </label>
      {flagging && (
        <>
          <div className="coach-entry-grid">
            <label>
              Flag audience
              <select
                value={audience}
                disabled={locked}
                onChange={(event) =>
                  setAudience(event.target.value as Audience)
                }
              >
                <option value="">Choose an audience</option>
                <option value="team">Team</option>
                <option value="player">Player</option>
              </select>
            </label>
            {audience === "player" && (
              <label>
                Player
                <select
                  value={playerId}
                  disabled={locked}
                  onChange={(event) => setPlayerId(event.target.value)}
                >
                  <option value="">Choose a player</option>
                  {players.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div hidden={!canPick || locked}>
            <RecentVideoPicker
              gameId={gameId}
              loadClip={captureShotFlagClip}
              title="Select Flag Start"
              doneLabel="Choose Start Point"
              preload
              buffer={buffer}
              onChoose={(clip, time, duration) =>
                setStart({
                  time,
                  capturedAt: clip.capturedAt,
                  selectedAt: new Date(
                    Date.parse(clip.capturedAt) - (duration - time) * 1000,
                  ).toISOString(),
                })
              }
            />
          </div>
          {start && (
            <>
              <p>Start point selected. Save Flag or use Next Turn.</p>
              <label>
                Flag note (optional)
                <textarea
                  maxLength={2000}
                  rows={3}
                  value={note}
                  disabled={locked}
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="primary"
                disabled={!canSave || saving}
                onClick={() => void saveSelectedFlag()}
              >
                {saving ? "Saving flag…" : "Save Flag"}
              </button>
              {locked && !saving && (
                <button
                  type="button"
                  onClick={() => {
                    resetFlag();
                    setStatus("Flag draft cleared.");
                  }}
                >
                  Clear flag draft
                </button>
              )}
            </>
          )}
        </>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  );
}
