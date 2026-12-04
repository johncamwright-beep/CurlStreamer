import { readTeamSettings } from "@/lib/providers/team-settings";
import { TeamSetupChecklist } from "@/components/TeamSetupChecklist";
import { teamLogoSource } from "@/components/TeamLogo";
import { redirect } from "next/navigation";
import { getAccountContext } from "@/lib/auth/account";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { AccountServiceUnavailable } from "@/components/AccountServiceUnavailable";
import { loadTeamHierarchyData } from "@/lib/team-hierarchy-data";
import { loadDashboardBroadcasts } from "@/lib/dashboard-broadcasts";
import { hasCoachAccess } from "@/lib/curlcoach/production-access";
import { GamesDashboard } from "./GamesDashboard";
import { parseGameSearch, parseGameView } from "./dashboard-query";
import "./dashboard.css";
import { readSetupProgress } from "@/lib/onboarding";

export default async function GamesPage({
  searchParams,
}: {
  searchParams: Promise<{
    tab?: string;
    season?: string;
    event?: string;
    sort?: string;
    q?: string;
  }>;
}) {
  const {
    data: { user },
  } = await (await createServerSupabaseClient()).auth.getUser();
  if (!user?.email_confirmed_at) redirect("/login");
  const result = await getAccountContext(user);
  if (!result.ok) return <AccountServiceUnavailable />;
  if (result.account.profile.status !== "active")
    return (
      <main className="mx-auto max-w-xl p-5">
        <section className="panel" role="alert">
          <h1 className="text-3xl font-black">Account access denied</h1>
          <p>This account is not currently active.</p>
        </section>
      </main>
    );
  const membership = result.account.membership;
  if (!membership) redirect("/onboarding");
  const reportAccess =
    process.env.CURLCOACH_ENABLED === "true" && user.email_confirmed_at
      ? hasCoachAccess(user.id, membership.organization_id).catch(() => false)
      : false;
  const settingsPromise = readTeamSettings(membership.organization_id).catch(
    () => null,
  );
  const hierarchy = await loadTeamHierarchyData(user);
  if (!hierarchy.ok) return <AccountServiceUnavailable />;
  const {
    tab: requestedTab,
    season: requestedSeason,
    event: requestedEvent,
    sort: requestedSort,
    q: requestedSearch,
  } = await searchParams;
  const season =
    hierarchy.seasons.find((s) => s.id === requestedSeason) ??
    hierarchy.seasons.find((s) => s.status === "active") ??
    hierarchy.seasons[0];
  const games = hierarchy.games.filter((g) => g.seasonId === season?.id);
  const events = hierarchy.events.filter((e) => e.seasonId === season?.id);
  const broadcasts = await loadDashboardBroadcasts(
    result.account,
    games.filter((g) => g.status !== "closed").map((g) => g.id),
  );
  const teamSettings = await settingsPromise;
  const setup =
    membership.role === "owner"
      ? readSetupProgress(
          user.user_metadata?.team_setup,
          membership.organization_id,
        )
      : null;
  return (
    <GamesDashboard
      emailGameReports={await reportAccess}
      account={result.account}
      accountLogo={teamSettings?.logo || teamLogoSource(membership.teamName)}
      games={games}
      events={events}
      seasons={hierarchy.seasons}
      season={season}
      tab={parseGameView(requestedTab)}
      sort={requestedSort === "oldest" ? "oldest" : "newest"}
      search={parseGameSearch(requestedSearch)}
      selectedEvent={requestedEvent}
      broadcasts={broadcasts}
      setupWalkthrough={
        membership.role === "owner" && (
          <TeamSetupChecklist
            organizationId={membership.organization_id}
            settings={teamSettings?.settings}
            logo={teamSettings?.logo ?? null}
            seasons={hierarchy.seasons.length}
            games={hierarchy.games.length}
            resumeStep={setup?.complete ? undefined : setup?.step}
          />
        )
      }
    />
  );
}
