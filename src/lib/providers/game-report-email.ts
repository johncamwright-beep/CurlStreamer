import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { CoachAccount } from "@/lib/curlcoach/production-access";
import { readGameCompletionSummary } from "@/lib/game-completion";
import { gameReportBundle, type GameReport } from "@/lib/curlcoach/game-report";
import { renderReportPDF } from "@/lib/curlcoach/report-pdf";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { loadProductionStreamerEvent } from "./curlcoach-production-streamer";
import { loadCoachStates } from "./curlcoach-store";
import { loadEventDifficulty } from "./shot-tracker-difficulty";
import { readPlayerContacts } from "./player-contacts";
import { deliverReportEmail, reportMailConfig } from "./report-email-transport";

export const gameEmailSelection = z.strictObject({
  gameId: z.uuid(),
  eventId: z.union([z.uuid(), z.literal("standalone")]),
});
export const confirmedGameEmail = gameEmailSelection.extend({
  previewRevision: z.string().regex(/^[0-9a-f]{64}$/),
});
export class GameEmailError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function flagLinks(report: GameReport) {
  return report.flags
    .filter((f) => f.url)
    .map((f) => {
      const shot = [
        f.shooter,
        f.end === null ? "" : "End " + f.end,
        f.stone === null ? "" : "Rock " + f.stone,
        f.type,
      ]
        .filter(Boolean)
        .join(" · ");
      return shot + "\n" + f.url;
    });
}

async function prepareGameReports(
  account: CoachAccount,
  selection: z.infer<typeof gameEmailSelection>,
) {
  const { gameId, eventId } = selection;
  const { event } = await loadProductionStreamerEvent(
    eventId,
    gameId,
    undefined,
    account,
    { includeGameRecording: true },
  );
  const game = event.games.find(
    (g) => g.id === gameId && g.eventId === eventId,
  );
  if (!game || event.organizationId !== account.organizationId)
    throw new GameEmailError("Game unavailable for this team.", 404);
  const [states, contacts, completion] = await Promise.all([
    loadCoachStates(account.organizationId, account.userId, [game.state]),
    readPlayerContacts(account.organizationId),
    game.status === "completed"
      ? readGameCompletionSummary(game.id)
      : undefined,
  ]);
  game.state = states[0];
  await loadEventDifficulty(
    { ...event, games: [game] },
    account.userId,
    false,
    true,
  );
  const bundle = gameReportBundle(
    game,
    event.name,
    account.organizationId,
    completion?.result.totals,
  );
  if (!bundle.hasData)
    throw new GameEmailError(
      "Chart a shot or save a flag for this game first.",
      409,
    );
  const recipients = bundle.players.map((player) => {
    const contact = contacts.find(
      (c) => c.player_id === player.key && c.player_name === player.title,
    );
    const to = contact?.email || contact?.parent_email || null;
    const cc =
      contact?.parent_email &&
      contact.parent_email.toLowerCase() !== to?.toLowerCase()
        ? [contact.parent_email]
        : [];
    return { key: player.key, name: player.title, to, cc };
  });
  const reports = [bundle.team, ...bundle.players].map(
    ({ key, title, layout, filename }) => ({
      key,
      title,
      layout,
      filename,
    }),
  );
  const previewRevision = createHash("sha256")
    .update(
      JSON.stringify([account.organizationId, gameId, reports, recipients]),
    )
    .digest("hex");
  return {
    bundle,
    eventName: event.name,
    preview: { reports, recipients, previewRevision },
  };
}

export async function previewGameReports(
  account: CoachAccount,
  selection: z.infer<typeof gameEmailSelection>,
) {
  return (await prepareGameReports(account, selection)).preview;
}

export async function sendGameReports(
  account: CoachAccount,
  selection: z.infer<typeof confirmedGameEmail>,
) {
  const { gameId } = selection;
  const { bundle, eventName, preview } = await prepareGameReports(
    account,
    selection,
  );
  if (preview.previewRevision !== selection.previewRevision)
    throw new GameEmailError(
      "Game data or recipients changed. Reload the preview before emailing.",
      409,
    );
  if (!reportMailConfig().success)
    throw new GameEmailError("Report email is unavailable.", 503);
  const db = createAdminSupabaseClient();
  const teamPDF = Buffer.from(
    (await renderReportPDF(bundle.team.layout)).output("arraybuffer"),
  );
  const results: { name: string; status: string }[] = [];
  for (const [index, player] of bundle.players.entries()) {
    const { to, cc } = preview.recipients[index];
    if (!to) {
      results.push({ name: player.title, status: "missing_contact" });
      continue;
    }
    const docs = [player, bundle.team];
    const key = createHash("sha256")
      .update(
        JSON.stringify([
          gameId,
          docs.map((d) => [d.key, d.layout]),
          to.toLowerCase(),
          cc.map((a) => a.toLowerCase()),
        ]),
      )
      .digest("hex");
    const args = {
      p_actor: account.userId,
      p_org: account.organizationId,
      p_game: gameId,
      p_key: key,
      p_lease: randomUUID(),
    };
    let status = "failed",
      claimed = false;
    try {
      const pdf = Buffer.from(
        (await renderReportPDF(player.layout)).output("arraybuffer"),
      );
      const claim = await db.rpc("game_report_email_delivery", {
        ...args,
        p_result: null,
      });
      if (claim.error) throw new Error("Delivery tracking unavailable");
      status = String(claim.data);
      if (status === "claimed") {
        claimed = true;
        const links = docs.flatMap((d) => {
          const list = flagLinks(d);
          return list.length ? [d.title, ...list] : [];
        });
        const delivery = await deliverReportEmail({
          to: [to],
          cc,
          title: player.title,
          eventName,
          subject: (bundle.matchup + " · Game reports")
            .replace(/[\r\n\u0000]/g, " ")
            .slice(0, 200),
          message: [
            "Hi " + player.title.split(/\s+/)[0] + ",",
            "Your individual and team game reports for " +
              bundle.matchup +
              " are attached.",
            ...links,
          ].join("\n\n"),
          senderName: "CurlStreamer · ShotTracker",
          pdf,
          filename: player.filename,
          extraPDF: { pdf: teamPDF, filename: bundle.team.filename },
        });
        const finished = await db.rpc("game_report_email_delivery", {
          ...args,
          p_result: delivery,
        });
        status = finished.error ? "unknown" : String(finished.data);
      }
    } catch {
      status = claimed ? "unknown" : "failed";
    }
    results.push({ name: player.title, status });
  }
  if (!results.length)
    throw new GameEmailError(
      "No charted players with an identifiable roster entry for this game.",
      409,
    );
  return { results };
}
