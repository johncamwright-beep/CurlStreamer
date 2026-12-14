"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReportStatus } from "@/lib/curlcoach/reports";
import EventReports from "./EventReports";

type EventItem = {
  id: string;
  name: string;
  date: string | null;
  complete: boolean;
  saved: number;
  started: boolean;
  processing: boolean;
  gameIds?: string[];
  players?: NonNullable<ReportStatus["players"]>;
};

const eventDate = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
function eventState(event: EventItem) {
  if (event.id === "standalone") return "";
  if (event.processing) return "Generating";
  if (event.saved === 3) return "";
  if (event.saved) return "Partly generated";
  if (event.started) return "Needs attention";
  return event.complete ? "Not generated" : "In progress";
}

export default function ReportsLibrary({
  initialEventId,
  initialGameId,
  active = true,
}: { initialEventId?: string; initialGameId?: string; active?: boolean } = {}) {
  const [events, setEvents] = useState<EventItem[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [readAttempt, setReadAttempt] = useState(0);
  const preferred = useRef(initialEventId);
  const saved = useRef(new Map<string, ReportStatus>());
  useEffect(() => {
    if (!active) return;
    const abort = new AbortController();
    setError("");
    fetch("/api/curlcoach/report-events", {
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !Array.isArray(data?.events))
          throw Error(data?.error ?? "Event list unavailable.");
        if (abort.signal.aborted) return;
        const list: EventItem[] = data.events;
        setEvents(list);
        setSelectedId(
          (id) =>
            list.find((e) => e.id === id)?.id ??
            list.find(
              (e) => initialGameId && e.gameIds?.includes(initialGameId),
            )?.id ??
            list.find((e) => e.id === preferred.current)?.id ??
            list.find((e) => e.saved || e.started)?.id ??
            list.find((e) => e.complete)?.id ??
            list[0]?.id ??
            "",
        );
      })
      .catch((e) => {
        if (!abort.signal.aborted)
          setError(e.message ?? "Event list unavailable.");
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [readAttempt, active, initialGameId]);

  const onStatus = useCallback(
    (status: ReportStatus | null) => {
      if (!status) {
        saved.current.delete(selectedId);
        setUsage(null);
        return;
      }
      const complete = status.entries.filter(
        (e) => e.status === "ready",
      ).length;
      // Keep completed reports in this mounted library only. Revalidate on return.
      if (complete === 3 && status.allowance.owned) {
        saved.current.delete(selectedId);
        if (saved.current.size >= 4)
          saved.current.delete(saved.current.keys().next().value!);
        saved.current.set(selectedId, status);
      } else saved.current.delete(selectedId);
      setEvents((list) =>
        list.map((e) =>
          e.id === selectedId
            ? {
                ...e,
                saved: complete,
                started: !!status.entries.length,
                processing: status.entries.some(
                  (r) => r.status === "processing" && !r.resumable,
                ),
                players:
                  status.entries
                    .find((r) => r.audience === "players")
                    ?.packet?.reports.map((r) => ({
                      key: r.key,
                      name: r.title,
                    })) ?? e.players,
              }
            : e,
        ),
      );
      setUsage({ id: selectedId, allowance: status.allowance });
    },
    [selectedId],
  );
  const [usage, setUsage] = useState<{
    id: string;
    allowance: ReportStatus["allowance"];
  } | null>(null);
  const selected = events.find((e) => e.id === selectedId);
  const allowance =
    usage?.id === selectedId
      ? usage.allowance
      : saved.current.get(selectedId)?.allowance;
  if (loading) return <p role="status">Loading events…</p>;
  if (error)
    return (
      <p role="alert">
        {error}{" "}
        <button
          className="btn-secondary"
          onClick={() => {
            setLoading(true);
            setReadAttempt((n) => n + 1);
          }}
        >
          Retry
        </button>
      </p>
    );
  if (!selected) return <p>Your scheduled events will appear here.</p>;
  return (
    <section className="report-library" aria-label="Event reports library">
      <aside className="report-events" aria-label="Events">
        <h2>Events</h2>
        <label className="report-event-picker">
          <span className="sr-only">Event</span>
          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {events.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
                {eventState(e) ? " · " + eventState(e) : ""}
              </option>
            ))}
          </select>
        </label>
        <nav aria-label="Report events" className="report-event-list">
          {events.map((e) => (
            <button
              type="button"
              key={e.id}
              aria-current={e.id === selectedId ? "page" : undefined}
              onClick={() => setSelectedId(e.id)}
            >
              <strong>{e.name}</strong>
              <small>
                {e.date && (
                  <time dateTime={e.date}>
                    {eventDate.format(
                      new Date(e.date.slice(0, 10) + "T12:00:00Z"),
                    )}
                  </time>
                )}
                {eventState(e) && <span>{eventState(e)}</span>}
              </small>
            </button>
          ))}
        </nav>
        {allowance && (
          <div className="report-usage">
            <span>Season report usage</span>
            <progress
              aria-label="Season report usage"
              max={allowance.limit}
              value={allowance.used}
            />
            <small>
              {allowance.used} / {allowance.limit} events this season
            </small>
          </div>
        )}
      </aside>
      <EventReports
        key={selectedId}
        eventId={selectedId}
        initialAudience={selected.saved ? "coach" : "team"}
        initialGameId={
          initialGameId && selected.gameIds?.includes(initialGameId)
            ? initialGameId
            : undefined
        }
        visible={active}
        playerTabs={selected.players}
        initialStatus={saved.current.get(selectedId)}
        onStatus={onStatus}
      />
    </section>
  );
}
