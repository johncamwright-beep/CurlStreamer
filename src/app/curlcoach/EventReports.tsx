"use client";
import ReportDocument from "./ReportDocument";
import { ReportEmail } from "./ReportEmail";
import {
  Component,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type {
  ReportAudience,
  ReportPacket,
  ReportStatus,
} from "@/lib/curlcoach/reports";
const audiences = [
  { id: "coach", label: "Coach report" },
  { id: "team", label: "Team report" },
  { id: "players", label: "Individual reports" },
] as const;
class ReportPreview extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <p role="alert">
        This report preview could not open. You can still select another saved
        report.
      </p>
    ) : (
      this.props.children
    );
  }
}

export default function EventReports({
  eventId,
  playerTabs = [],
  initialStatus,
  loadPlayerTabs = false,
  visible = true,
  onStatus,
}: {
  eventId: string;
  playerTabs?: NonNullable<ReportStatus["players"]>;
  initialStatus?: ReportStatus;
  loadPlayerTabs?: boolean;
  visible?: boolean;
  onStatus?: (status: ReportStatus | null) => void;
}) {
  const [status, setStatus] = useState<ReportStatus | null>(
      initialStatus ?? null,
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState<ReportAudience | null>(null),
    [selected, setSelected] = useState<string>("coach");
  const [earlyTabs, setEarlyTabs] = useState<
    NonNullable<ReportStatus["players"]>
  >([]);
  useEffect(() => {
    if (!loadPlayerTabs) return;
    const c = new AbortController();
    void fetch(
      `/api/curlcoach/reports?eventId=${encodeURIComponent(eventId)}&view=players`,
      { signal: c.signal, cache: "no-store" },
    )
      .then(async (r) => {
        if (r.ok) {
          const data = await r.json();
          if (!c.signal.aborted && Array.isArray(data?.players))
            setEarlyTabs(data.players);
        }
      })
      .catch(() => undefined); // The full report response also carries these names.
    return () => c.abort();
  }, [eventId, loadPlayerTabs]);
  const [generatingSet, setGeneratingSet] = useState(false);

  const [failures, setFailures] = useState<
    Partial<Record<ReportAudience, string>>
  >({});
  const [downloading, setDownloading] = useState(false);
  const active = useRef<AbortController | null>(null);
  const lifetime = useRef<AbortController | null>(null);
  const load = useCallback(
    async (signal?: AbortSignal) => {
      const r = await fetch(
        `/api/curlcoach/reports?eventId=${encodeURIComponent(eventId)}`,
        { cache: "no-store", signal },
      );
      const result = await r.json().catch(() => null);
      if (
        !r.ok ||
        !Array.isArray(result?.entries) ||
        !Array.isArray(result?.allowance?.completed)
      )
        throw new Error(
          result?.error ??
            "Report status could not be loaded. Refresh to try again.",
        );
      if (!signal?.aborted) {
        setStatus(result);
        onStatus?.(result);
      }
    },
    [eventId, onStatus],
  );
  useEffect(() => {
    const c = new AbortController();
    lifetime.current = c;
    return () => {
      c.abort();
      active.current?.abort();
    };
  }, [eventId]);
  useEffect(() => {
    if (!visible) return;
    const c = new AbortController();
    setError("");
    void load(c.signal).catch((e) => {
      if (!c.signal.aborted) {
        setStatus(null);
        onStatus?.(null);
        setError(e.message);
      }
    });
    return () => c.abort();
  }, [load, onStatus, visible]);
  const processing = status?.entries.some(
    (e) => e.status === "processing" && !e.resumable,
  );
  useEffect(() => {
    // Local generation refreshes after each completed step. Poll only work
    // started elsewhere; each status read also loads the event's analytics.
    if (!processing || busy || !visible) return;
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (document.visibilityState === "visible")
        await load(c.signal).catch(() => undefined);
      if (!c.signal.aborted) timer = setTimeout(poll, 15000);
    }
    timer = setTimeout(poll, 15000);
    return () => {
      clearTimeout(timer);
      c.abort();
    };
  }, [processing, busy, load, visible]);
  async function generate(audience: ReportAudience, upgrade = false) {
    if (busy) return;
    setBusy(audience);
    setSelected(audience);
    setError("");
    setFailures((f) => ({ ...f, [audience]: undefined }));
    const c = new AbortController();
    active.current = c;
    try {
      for (;;) {
        const r = await fetch("/api/curlcoach/reports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventId, audience, upgrade }),
          signal: c.signal,
        });
        const data = await r.json();
        if (!r.ok || !Array.isArray(data?.packet?.reports))
          throw new Error(
            data?.error ??
              "The report response was incomplete. Check the saved reports and retry.",
          );
        if (!c.signal.aborted) {
          setStatus((s) =>
            s
              ? {
                  ...s,
                  entries: [
                    ...s.entries.filter((e) => e.audience !== audience),
                    {
                      audience,
                      status:
                        data.packet?.complete === false
                          ? "processing"
                          : "ready",
                      resumable: data.packet?.complete === false,
                      stale: false,
                      packet: data.packet as ReportPacket,
                    },
                  ],
                }
              : s,
          );
          await load(c.signal);
          if (data.packet?.complete === false) continue;
          return true;
        }
        break;
      }
    } catch (e) {
      if (!c.signal.aborted) {
        setFailures((f) => ({
          ...f,
          [audience]: e instanceof Error ? e.message : "Report unavailable.",
        }));
        void load(c.signal).catch(() => undefined);
      }
    } finally {
      if (!c.signal.aborted) setBusy(null);
    }
  }
  const selectedAudience = selected.split(":")[0] as ReportAudience;
  const entry = status?.entries.find((e) => e.audience === selectedAudience);
  const packet = entry?.packet;
  const current = selected.includes(":")
    ? packet?.reports.find(
        (r) => r.key === selected.slice(selected.indexOf(":") + 1),
      )
    : packet?.reports[0];
  const missing = audiences.filter(
    (a) =>
      !status?.entries.some((e) => e.audience === a.id && e.status === "ready"),
  );
  const canGenerate =
    !!status?.configured &&
    status.eligible &&
    status.allowance.owned &&
    (status.allowance.reserved ||
      status.allowance.used < status.allowance.limit) &&
    missing.some(
      (a) =>
        !status.allowance.completed.includes(a.id) ||
        status.entries.some(
          (e) =>
            e.audience === a.id && e.version === (a.id === "players" ? 12 : 9),
        ),
    );
  const outdated = audiences.filter((a) =>
    status?.entries.some(
      (e) =>
        e.audience === a.id &&
        e.packet &&
        e.status === "ready" &&
        (a.id === "players"
          ? e.packet.policy !== "shot-tracker-event-v12"
          : (e.version ?? 8) < 9 &&
            !["shot-tracker-event-v9", "shot-tracker-event-v11"].includes(
              e.packet.policy,
            )),
    ),
  );
  const canUpgrade =
    !!status?.configured &&
    status.eligible &&
    status.allowance.owned &&
    outdated.length > 0;
  async function generateSet(upgrade = false) {
    if (generatingSet || busy || !(upgrade ? canUpgrade : canGenerate)) return;
    setGeneratingSet(true);
    try {
      for (const a of upgrade ? outdated : missing) {
        if (lifetime.current?.signal.aborted) break;
        await generate(
          a.id,
          upgrade || !!status?.allowance.completed.includes(a.id),
        );
      }
    } finally {
      setGeneratingSet(false);
    }
  }
  async function download() {
    if (!current || !packet || downloading) return;
    setDownloading(true);
    try {
      const { downloadReportPDF } = await import("@/lib/curlcoach/report-pdf");
      await downloadReportPDF(current, packet.eventName);
    } catch {
      setError("The PDF could not be downloaded. Please try again.");
    } finally {
      setDownloading(false);
    }
  }
  const playerEntry = status?.entries.find((e) => e.audience === "players");
  const savedPlayers = playerEntry?.packet?.reports ?? [];
  // Saved keys and names are authoritative for old editions, even if today's roster changed.
  const players = savedPlayers.map((r) => ({ key: r.key, name: r.title }));
  const provisional = status
    ? (status.players ?? [])
    : loadPlayerTabs
      ? earlyTabs
      : playerTabs;
  for (const player of playerEntry?.status === "ready" ? [] : provisional) {
    if (!players.some((p) => p.key === player.key)) players.push(player);
  }
  const choices = [
    { key: "coach", name: "Coach", label: "Coach report" },
    { key: "team", name: "Team", label: "Team report" },
    ...players.map((p) => {
      const first = p.name.trim().split(/\s+/)[0];
      const unique =
        players.filter((other) => other.name.trim().split(/\s+/)[0] === first)
          .length === 1;
      return {
        key: "players:" + p.key,
        name: unique ? first : p.name,
        label: p.name,
      };
    }),
  ];
  const selectedKey =
    selected === "players" && current ? "players:" + current.key : selected;
  return (
    <section className="report-viewer" aria-label="Shot Tracker event reports">
      <div className="report-actions">
        {canUpgrade && (
          <button
            className="btn-secondary"
            disabled={generatingSet || !!busy || !!processing}
            onClick={() => void generateSet(true)}
          >
            {outdated.length === 1 && outdated[0].id === "players"
              ? "Update player reports"
              : "Update reports"}
          </button>
        )}
        {status && !!missing.length && (
          <button
            className="btn"
            disabled={!canGenerate || generatingSet || !!busy || !!processing}
            onClick={() => void generateSet()}
          >
            {generatingSet || busy || processing
              ? "Generating reports…"
              : missing.length === audiences.length
                ? "Generate reports"
                : "Generate remaining reports"}
          </button>
        )}
        {current && packet && (
          <>
            {selectedAudience !== "coach" && entry?.status === "ready" && (
              <ReportEmail
                key={eventId + ":" + selectedAudience + ":" + current.key}
                eventId={eventId}
                audience={selectedAudience}
                reportKey={current.key}
              />
            )}
            <button
              className="btn"
              onClick={() => void download()}
              disabled={downloading}
            >
              {downloading ? "Preparing PDF…" : "Download PDF"}
            </button>
          </>
        )}
      </div>
      <nav className="report-switcher" aria-label="Event report list">
        {choices.map((c) => (
          <button
            type="button"
            key={c.key}
            aria-label={c.label}
            aria-current={selectedKey === c.key ? "page" : undefined}
            onClick={() => setSelected(c.key)}
          >
            {c.name}
          </button>
        ))}
      </nav>
      {status &&
        (busy ||
          processing ||
          Object.values(failures).some(Boolean) ||
          status.entries.some((e) => e.status === "failed" || e.resumable)) && (
          <div className="report-progress" aria-live="polite">
            {audiences.map((a) => {
              const item = status.entries.find((e) => e.audience === a.id);
              const failed = failures[a.id] || item?.status === "failed";
              if (
                item?.status === "ready" ||
                (!failed &&
                  !item?.resumable &&
                  !(busy === a.id || item?.status === "processing"))
              )
                return null;
              const remaining =
                a.id === "players"
                  ? players.filter(
                      (p) =>
                        !item?.readyKeys?.includes(p.key) &&
                        !item?.packet?.reports.some((r) => r.key === p.key),
                    )
                  : [];
              return (
                <div key={a.id}>
                  <p>
                    {remaining[0]?.name ?? a.label} ·{" "}
                    {failed
                      ? "Needs retry"
                      : busy === a.id || processing
                        ? "Generating…"
                        : "Ready to resume"}
                  </p>
                  {failures[a.id] && <p role="alert">{failures[a.id]}</p>}
                </div>
              );
            })}
          </div>
        )}
      {error && (
        <p role="alert">
          {error}{" "}
          <button
            className="btn-secondary"
            onClick={() => {
              setError("");
              const signal = lifetime.current?.signal;
              void load(signal).catch((e) => {
                if (!signal?.aborted) setError(e.message);
              });
            }}
          >
            Retry
          </button>
        </p>
      )}
      {status && !status.allowance.owned && (
        <p>These reports are private to another coaching account.</p>
      )}
      {status &&
        !status.allowance.reserved &&
        status.allowance.used >= status.allowance.limit && (
          <p>Your team has used its twenty events this season.</p>
        )}
      {status && !status.configured && !!missing.length && (
        <p>Generation is unavailable. Saved reports can still be viewed.</p>
      )}
      {current && packet ? (
        <ReportPreview
          key={
            eventId +
            ":" +
            selectedAudience +
            ":" +
            current.key +
            ":" +
            packet.generatedAt
          }
        >
          <ReportDocument report={current} eventName={packet.eventName} />
        </ReportPreview>
      ) : (
        !error && (
          <p className="report-empty" role="status">
            {!status
              ? "Opening report…"
              : status.reason ||
                (busy || generatingSet || processing
                  ? "Generating reports…"
                  : "No report generated yet.")}
          </p>
        )
      )}
    </section>
  );
}
