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
import ShotFlagControls, { type FlagAudience } from "./ShotFlagControls";
import type { FlagDetails } from "@/lib/curlcoach/flag-details";
import type { PreviewBuffer } from "@/lib/curlcoach/rolling-preview";

type StartPoint = { selectedAt: string; capturedAt: string };
type FlagSaveResult = "none" | "saved" | "failed";
export type LocalFlagHandle = {
  saveSelectedFlag: () => Promise<FlagSaveResult>;
};
export default function LocalFlagCapture({
  gameId,
  players,
  defaultPlayerId,
  shotContext,
  getChartedShotId,
  onSaved,
  ref,
  buffer,
}: {
  gameId: string;
  players: readonly { id: string; name: string }[];
  defaultPlayerId: string;
  shotContext: StandaloneShotContext;
  getChartedShotId: () => Promise<string>;
  onSaved: () => void;
  ref?: Ref<LocalFlagHandle>;
  buffer?: PreviewBuffer;
}) {
  const [flagging, setFlagging] = useState(false);
  const [audience, setAudience] = useState<FlagAudience>("player");
  const [kind, setKind] = useState<FlagDetails["kind"]>("miss");
  const [positiveFeedback, setPositiveFeedback] = useState<string[]>([]);
  const details: FlagDetails =
    kind === "highlight" ? { kind, positiveFeedback } : { kind };
  function setDetails(next: FlagDetails) {
    setKind(next.kind);
    if (next.kind === "highlight" && next.positiveFeedback)
      setPositiveFeedback(next.positiveFeedback);
  }
  const [notes, setNotes] = useState({ miss: "", highlight: "" });
  const note = notes[details.kind];
  const [start, setStart] = useState<StartPoint | null>(null);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const [status, setStatus] = useState("");
  const saveRequest = useRef<{
    controller: AbortController;
    result: Promise<FlagSaveResult>;
  } | null>(null);
  const payload = useRef<string | null>(null);
  const player = players.find((member) => member.id === defaultPlayerId);
  const canPick = audience === "team" || (audience === "player" && !!player);
  const canSave = locked || canPick;
  const hasContent =
    !!start ||
    !!note.trim() ||
    (details.kind === "highlight" && !!details.positiveFeedback?.length);
  useEffect(() => () => saveRequest.current?.controller.abort(), []);

  function resetFlag() {
    setFlagging(false);
    setAudience("player");
    setStart(null);
    setNotes({ miss: "", highlight: "" });
    setKind("miss");
    setPositiveFeedback([]);
    setLocked(false);
    payload.current = null;
  }

  function saveSelectedFlag(): Promise<FlagSaveResult> {
    if (saveRequest.current) return saveRequest.current.result;
    if (!flagging || !hasContent) return Promise.resolve("none");
    if (!audience || !canSave) {
      setStatus("Choose who the flag is for before saving it.");
      return Promise.resolve("failed");
    }
    const controller = new AbortController();
    setSaving(true);
    setLocked(true);
    setStatus("Saving flag…");
    const result = submitFlag(controller);
    saveRequest.current = { controller, result };
    return result;
  }

  async function submitFlag(
    controller: AbortController,
  ): Promise<FlagSaveResult> {
    try {
      const now = new Date().toISOString();
      payload.current ??= JSON.stringify({
        review: {
          version: 1,
          id: crypto.randomUUID(),
          gameId,
          audience,
          notes: note,
          flagDetails: { ...details, hasVideo: !!start },
          selectedAt: start?.selectedAt ?? now,
          capturedAt: start?.capturedAt ?? now,
          timingEstimated: true,
          shotContext,
        },
        shotId: null,
        chartedShotId: await getChartedShotId(),
        ...(audience === "player" ? { playerId: defaultPlayerId } : {}),
        expectedRevision: 0,
      });
      const response = await fetch("/api/curlcoach/local-review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload.current,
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
      <ShotFlagControls
        enabled={flagging}
        audience={audience}
        playerName={player?.name}
        details={details}
        onDetails={setDetails}
        disabled={locked}
        onAudience={setAudience}
        onEnabled={(enabled) => {
          setStatus("");
          if (enabled) {
            setAudience(player ? "player" : "team");
            setFlagging(true);
          } else resetFlag();
        }}
      />
      {flagging && (
        <>
          <div hidden={!canPick || locked}>
            <RecentVideoPicker
              gameId={gameId}
              loadClip={captureShotFlagClip}
              title="Select Flag Start"
              doneLabel="Choose Start Point"
              preload
              buffer={buffer}
              onUseOpenTime={(openedAt) =>
                setStart({ selectedAt: openedAt, capturedAt: openedAt })
              }
              onChoose={(clip, time, duration) =>
                setStart({
                  capturedAt: clip.capturedAt,
                  selectedAt: new Date(
                    Date.parse(clip.capturedAt) - (duration - time) * 1000,
                  ).toISOString(),
                })
              }
            />
          </div>
          {start && <p>Start point selected. Save Flag or use Next Turn.</p>}
          <label>
            {details.kind === "highlight" ? "Highlight note" : "Miss note"}{" "}
            (optional)
            <textarea
              maxLength={2000}
              rows={3}
              value={note}
              disabled={locked}
              onChange={(event) =>
                setNotes({ ...notes, [details.kind]: event.target.value })
              }
            />
          </label>
          <button
            type="button"
            className="primary"
            disabled={!hasContent || !canSave || saving}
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
      {status && <p role="status">{status}</p>}
    </section>
  );
}
