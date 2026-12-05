import { notFound } from "next/navigation";
import { AppNavigation } from "@/components/AppNavigation";
import { requireCoachAccount } from "@/lib/curlcoach/production-access";
import ReportsLibrary from "@/app/curlcoach/ReportsLibrary";
export const dynamic = "force-dynamic";
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ gameId?: string }>;
}) {
  if (
    process.env.CURLCOACH_ENABLED !== "true" ||
    !(await requireCoachAccount())
  )
    notFound();
  return (
    <>
      <AppNavigation signedIn />
      <main className="mx-auto max-w-6xl p-4 md:p-6">
        <ReportsLibrary initialGameId={(await searchParams).gameId} />
      </main>
    </>
  );
}
