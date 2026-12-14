import type { ShotMetric } from "@/lib/curlcoach/flag-shot-metrics";
export function ShotMetrics({ metrics }: { metrics: ShotMetric[] }) {
  if (!metrics.length) return null;
  return (
    <dl className="flag-shot-metrics">
      {metrics.map((m) => (
        <div key={m.label}>
          <dt>{m.label}</dt>
          <dd>{m.value}</dd>
        </div>
      ))}
    </dl>
  );
}
