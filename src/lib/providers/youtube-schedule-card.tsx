import React from "react";
import type { ScheduledThumbnail } from "./youtube-thumbnail";

const cyan = "#55f2f5";
function short(value: string, maximum: number) {
  return value.length > maximum
    ? value.slice(0, maximum - 1).trimEnd() + "…"
    : value;
}
export function ScheduleMatchCard({
  info,
  logo,
}: {
  info: ScheduledThumbnail;
  logo: string;
}) {
  const instant = new Date(info.scheduledStart);
  const fmt = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { timeZone: info.timezone, ...options });
  const day = fmt({ weekday: "short", month: "short", day: "numeric" });
  const clock = fmt({ hour: "numeric", minute: "2-digit" });
  const timezone =
    fmt({ timeZoneName: "short" })
      .formatToParts(instant)
      .find((part) => part.type === "timeZoneName")?.value ?? info.timezone;
  const groups: {
    day: string;
    entries: NonNullable<ScheduledThumbnail["schedule"]>;
  }[] = [];
  for (const entry of info.schedule ?? []) {
    const key = day.format(new Date(entry.scheduledStart)).toUpperCase();
    let group = groups.at(-1);
    if (!group || group.day !== key || group.entries.length >= 3) {
      group = { day: key, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  }
  // Keep a readable schedule window for long events, always including this game.
  const selected = Math.max(
    0,
    groups.findIndex((group) =>
      group.entries.some((entry) => entry.id === info.currentGameId),
    ),
  );
  const start = Math.max(0, Math.min(selected - 1, groups.length - 4));
  const columns = groups.slice(start, start + 4);
  const complete = columns.length === groups.length;
  const title = [
    info.eventTitle ?? info.eventName,
    info.playoffRound ?? (info.gameNumber ? `Game ${info.gameNumber}` : null),
  ]
    .filter(Boolean)
    .join(" / ");
  const nameSize = (name: string) =>
    Math.min(66, Math.floor(850 / Math.max(1, Math.min(name.length, 36))));
  return (
    <div
      style={{
        display: "flex",
        position: "relative",
        width: 1280,
        height: 720,
        color: "white",
        fontFamily: "Barlow",
        fontWeight: 700,
      }}
    >
      <img
        src={info.matchBackdrop}
        alt=""
        width={1280}
        height={720}
        style={{ position: "absolute", top: 0, left: 0, objectFit: "contain" }}
      />
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 20,
          left: 38,
          width: 410,
          flexDirection: "column",
        }}
      >
        <img
          src={logo}
          alt="CurlStreamer"
          width={294}
          height={57}
          style={{ objectFit: "contain", objectPosition: "left" }}
        />
        <div
          style={{
            display: "flex",
            fontSize: title.length > 40 ? 19 : 23,
            color: cyan,
            fontWeight: 700,
            letterSpacing: 2,
            marginTop: 12,
            height: 44,
          }}
        >
          {short(title.toUpperCase(), 65)}
        </div>
        <div
          style={{
            display: "flex",
            height: 75,
            alignItems: "center",
            fontFamily: "Barlow Condensed",
            fontSize: nameSize(info.homeName),
            fontWeight: 700,
            lineHeight: 1.05,
          }}
        >
          {short(info.homeName.toUpperCase(), 36)}
        </div>
        <div
          style={{
            display: "flex",
            color: cyan,
            fontSize: 30,
            fontWeight: 700,
            height: 37,
          }}
        >
          VS
        </div>
        <div
          style={{
            display: "flex",
            height: 85,
            alignItems: "flex-start",
            fontFamily: "Barlow Condensed",
            fontSize: nameSize(info.awayName),
            fontWeight: 700,
            lineHeight: 1.05,
          }}
        >
          {short(info.awayName.toUpperCase(), 36)}
        </div>
        <div
          style={{
            display: "flex",
            borderTop: "2px solid #79949e",
            paddingTop: 13,
            fontSize: 27,
            fontWeight: 700,
          }}
        >
          {fmt({
            weekday: "short",
            month: "short",
            day: "numeric",
            year: "numeric",
          })
            .format(instant)
            .toUpperCase()}
        </div>
        <div
          style={{
            display: "flex",
            color: cyan,
            fontSize: 46,
            fontWeight: 700,
            marginTop: 4,
          }}
        >
          {clock.format(instant)} {timezone}
        </div>
        {info.location ? (
          <div
            style={{
              display: "flex",
              fontSize: info.location.length > 34 ? 19 : 23,
              marginTop: 7,
            }}
          >
            {short(info.location, 65)}
          </div>
        ) : null}
      </div>
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 510,
          left: 40,
          width: 1200,
          flexDirection: "column",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            paddingBottom: 5,
            borderBottom: "1px solid #637b86",
            fontWeight: 700,
          }}
        >
          <span style={{ fontSize: 29 }}>
            {columns.length
              ? complete
                ? "FULL TOURNAMENT SCHEDULE"
                : "TOURNAMENT SCHEDULE · SELECTED DATES"
              : "WATCH LIVE ON CURLSTREAMER"}
          </span>
          <span style={{ fontSize: 23 }}>ALL TIMES {timezone}</span>
        </div>
        <div style={{ display: "flex", marginTop: 9 }}>
          {columns.map((group, index) => (
            <div
              key={`${group.day}-${index}`}
              style={{
                display: "flex",
                flexDirection: "column",
                width: 1200 / columns.length,
                paddingLeft: index ? 20 : 0,
                paddingRight: 14,
                borderLeft: index
                  ? "2px solid #b7c9d0"
                  : "0px solid transparent",
              }}
            >
              <div
                style={{
                  display: "flex",
                  fontSize: 25,
                  color: "#c3cbd5",
                  fontWeight: 700,
                  marginBottom: 6,
                }}
              >
                {group.day}
              </div>
              {group.entries.map((entry) => (
                <div
                  key={entry.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    background:
                      entry.id === info.currentGameId ? cyan : "transparent",
                    color:
                      entry.id === info.currentGameId ? "#001923" : "white",
                    padding: "2px 5px",
                    lineHeight: 1,
                    minHeight: 35,
                    fontSize:
                      group.entries.length > 2
                        ? columns.length > 3
                          ? 17
                          : 22
                        : columns.length > 3
                          ? 20
                          : 26,
                    fontWeight: 700,
                  }}
                >
                  <span
                    style={{
                      width: columns.length > 3 ? 112 : 145,
                      flexShrink: 0,
                    }}
                  >
                    {clock.format(new Date(entry.scheduledStart))}
                  </span>
                  <div style={{ display: "flex", flexDirection: "column" }}>
                    <span>
                      {short(entry.label, columns.length > 3 ? 17 : 22)}
                    </span>
                    {entry.conditional ? (
                      <span style={{ fontSize: 11, marginTop: 2, color: cyan }}>
                        IF QUALIFIED
                      </span>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
