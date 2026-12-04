"use client";
import { useRef, useState } from "react";
const labels: Record<string, string> = {
  accepted: "Sent",
  already_sent: "Already sent",
  sending: "Send in progress",
  limit: "Hourly email limit reached",
  missing_contact: "No saved email",
  unknown: "Delivery unconfirmed",
  failed: "Could not send",
};
export function GameReportEmail({
  gameId,
  eventId,
  title,
}: {
  gameId: string;
  eventId: string;
  title: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [results, setResults] = useState<{ name: string; status: string }[]>(
    [],
  );
  async function send() {
    if (!dialog.current?.open) dialog.current?.showModal();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setResults([]);
    setMessage("Sending game reports…");
    try {
      const response = await fetch("/api/curlcoach/game-report-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, gameId }),
      });
      const result = await response.json();
      if (!response.ok)
        throw Error(result.error || "Game reports could not be sent.");
      setResults(result.results);
      setMessage("");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Delivery unconfirmed. Check again before resending.",
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="dashboard-email-reports"
        aria-label={"Email game reports for " + title}
        onClick={() => void send()}
      >
        {busy ? "Sending…" : "Email reports"}
      </button>
      <dialog
        ref={dialog}
        className="dashboard-report-receipt"
        aria-label="Game report emails"
      >
        <h2>Game report emails</h2>
        <p>{title}</p>
        <div role="status">
          {message && <p>{message}</p>}
          {results.length > 0 && (
            <ul>
              {results.map((r, i) => (
                <li key={i}>
                  <strong>{r.name}</strong>
                  <span>{labels[r.status] ?? "Delivery unconfirmed"}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <button
          autoFocus
          type="button"
          className="btn-secondary"
          onClick={() => dialog.current?.close()}
        >
          Close
        </button>
      </dialog>
    </>
  );
}
