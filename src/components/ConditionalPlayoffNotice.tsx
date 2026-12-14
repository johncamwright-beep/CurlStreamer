import Link from "next/link";
import { playoffTitle, type PlayoffConfig } from "@/lib/playoffs";
export function ConditionalPlayoffNotice({
  id,
  config,
}: {
  id: string;
  config: PlayoffConfig;
}) {
  return (
    <main className="p-8">
      <h1 className="text-2xl font-bold">{playoffTitle(config)}</h1>
      <p className="my-4">
        Confirm qualification in Edit game before scoring or broadcasting.
      </p>
      <Link
        className="btn-secondary inline-flex min-h-11 items-center"
        href={`/games/${id}/edit`}
      >
        Edit playoff game
      </Link>
    </main>
  );
}
