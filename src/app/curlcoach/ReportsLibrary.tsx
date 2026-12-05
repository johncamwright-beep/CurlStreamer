"use client";
import { useState } from "react";
import EventReportLibrary from "./EventReportLibrary";
import GameReports from "./GameReports";

export default function ReportsLibrary({
  initialEventId,
  initialGameId,
  active = true,
}: {
  initialEventId?: string;
  initialGameId?: string;
  active?: boolean;
}) {
  const [scope, setScope] = useState(initialGameId ? "Game" : "Event");
  return (
    <div className="grid min-w-0 gap-3">
      <nav className="flex flex-wrap gap-2" aria-label="Report type">
        {["Event", "Game"].map((type) => (
          <button
            type="button"
            key={type}
            className={scope === type ? "btn-primary" : "btn-secondary"}
            aria-pressed={scope === type}
            onClick={() => setScope(type)}
          >
            {type} reports
          </button>
        ))}
      </nav>
      {scope === "Event" ? (
        <EventReportLibrary active={active} initialEventId={initialEventId} />
      ) : (
        active && <GameReports initialGameId={initialGameId} />
      )}
    </div>
  );
}
