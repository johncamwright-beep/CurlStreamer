"use client";
import { useEffect, useRef, useState } from "react";
import { ReportSheet } from "./ReportDocument";
import type { previewGameReports } from "@/lib/providers/game-report-email";
import type { GameReportItem } from "@/lib/curlcoach/game-report";
type Preview = Awaited<ReturnType<typeof previewGameReports>>;
const endpoint = "/api/curlcoach/game-reports";
const labels: Record<string, string> = {
  accepted: "Sent",
  already_sent: "Already sent",
  sending: "Send in progress",
  limit: "Hourly email limit reached",
  missing_contact: "No saved email",
  unknown: "Delivery unconfirmed",
  failed: "Could not send",
};

function useReportRead<T>(url: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await fetch(url, {
          signal: controller.signal,
          cache: "no-store",
        });
        const result = await response.json();
        if (!response.ok)
          throw Error(result.error || "Could not load reports.");
        if (!controller.signal.aborted) setData(result);
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : "Could not load reports.");
      }
    }
    void read();
    return () => controller.abort();
  }, [url, attempt]);
  return {
    data,
    error,
    reload: () => {
      setError("");
      setData(null);
      setAttempt((a) => a + 1);
    },
  };
}

export default function GamePreview({
  game,
  reportKey,
  onFlagLinked,
}: {
  game: GameReportItem;
  reportKey: string;
  onFlagLinked?: () => void;
}) {
  const preview = useReportRead<Preview>(
    endpoint +
      "?" +
      new URLSearchParams({ eventId: game.eventId, gameId: game.id }),
  );
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [results, setResults] = useState<{ name: string; status: string }[]>(
    [],
  );
  const sending = useRef(false);
  const confirm = useRef<HTMLDialogElement>(null);
  const data = preview.data;
  const report = data?.reports.find((r) => r.key === reportKey);
  async function download() {
    if (!report) return;
    try {
      const { renderReportPDF } = await import("@/lib/curlcoach/report-pdf");
      (await renderReportPDF(report.layout)).save(report.filename);
    } catch {
      setNotice("PDF could not be downloaded.");
    }
  }
  async function send() {
    if (!data || stale || sending.current || !confirm.current?.open) return;
    sending.current = true;
    setBusy(true);
    setNotice("");
    setResults([]);
    try {
      const res = await fetch("/api/curlcoach/game-report-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: game.eventId,
          gameId: game.id,
          previewRevision: data.previewRevision,
        }),
      });
      const receipt = await res.json();
      if (res.status === 409) setStale(true);
      if (!res.ok)
        throw Error(receipt.error || "Could not email game reports.");
      setResults(receipt.results);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Delivery unconfirmed.");
    } finally {
      sending.current = false;
      setBusy(false);
      confirm.current?.close();
    }
  }
  if (!data)
    return (
      <div role="status">
        {preview.error || "Loading game reports…"}{" "}
        {preview.error && (
          <button className="btn" onClick={preview.reload}>
            Reload preview
          </button>
        )}
      </div>
    );
  if (!report) return <p role="status">This game report is unavailable.</p>;
  return (
    <>
      <div className="report-actions">
        <button className="btn" type="button" onClick={() => void download()}>
          Download PDF
        </button>
        <button
          className="btn"
          type="button"
          disabled={stale || busy}
          onClick={() => confirm.current?.showModal()}
        >
          Review email
        </button>
      </div>
      <div role="status">
        {notice && <p>{notice}</p>}
        {stale && (
          <button
            className="btn"
            onClick={() => {
              setStale(false);
              setNotice("");
              preview.reload();
            }}
          >
            Reload preview
          </button>
        )}
        {results.map((r, i) => (
          <p key={i}>
            {r.name} · {labels[r.status] ?? "Delivery unconfirmed"}
          </p>
        ))}
      </div>
      <ReportSheet
        {...report.layout}
        group={report.key === "team"}
        onFlagLinked={() => {
          setNotice("");
          setStale(false);
          preview.reload();
          onFlagLinked?.();
        }}
      />
      <dialog
        className="game-email-dialog"
        ref={confirm}
        aria-label="Review game report email"
        onCancel={(e) => {
          if (sending.current) e.preventDefault();
        }}
      >
        <h2>Review game report email</h2>
        <p>
          {game.label} · vs {game.opponent}
        </p>
        <p>Each player receives their own report and the team report.</p>
        <ul>
          {data.recipients.map((r) => (
            <li key={r.key}>
              <strong>{r.name}</strong> · {r.to ?? "No saved email"}{" "}
              {r.cc.length > 0 && "(CC " + r.cc.join(", ") + ")"}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            autoFocus
            type="button"
            className="btn-secondary"
            disabled={busy}
            onClick={() => confirm.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || !data.recipients.some((r) => r.to)}
            onClick={() => void send()}
          >
            {busy ? "Sending…" : "Send game reports"}
          </button>
        </div>
      </dialog>
    </>
  );
}
