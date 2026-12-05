import { shotTypes, type Shot } from "./model";
import { shotSubtypes } from "./shot-subtypes";

type ReportShot = Pick<Shot, "type"> & { shotSubtype?: string | null };
const subtypes = new Map(
  shotSubtypes.map((s) => [
    s.id,
    {
      parent: s.standard,
      label:
        s.standard +
        " - " +
        (s.standard === "Hit & Roll"
          ? s.name.replace(/^Hit and Roll /, "")
          : s.name),
    },
  ]),
);

export function reportShotLabel(shot: ReportShot) {
  const subtype = shot.shotSubtype ? subtypes.get(shot.shotSubtype) : undefined;
  return subtype && subtype.parent === shot.type ? subtype.label : shot.type;
}

// Parent rows contain only attempts without a valid recorded subtype.
// Keep the original evidence IDs for the ten standard shot types.
const categories = [
  ...shotTypes.map((label, index) => ({ label, key: String(index) })),
  ...Array.from(subtypes, ([id, { label }]) => ({ label, key: id })),
];
export function reportShotGroups<T extends ReportShot>(
  shots: T[],
  includeEmptyParents = false,
) {
  const groups = new Map<string, T[]>();
  for (const shot of shots) {
    const label = reportShotLabel(shot);
    if (!label) continue;
    const pool = groups.get(label);
    if (pool) pool.push(shot);
    else groups.set(label, [shot]);
  }
  return categories.flatMap(({ label, key }, i) => {
    const pool = groups.get(label);
    return pool || (includeEmptyParents && i < shotTypes.length)
      ? [{ label, key, shots: pool ?? [] }]
      : [];
  });
}
