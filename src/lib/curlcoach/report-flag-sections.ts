import type { ReportBlock } from "./report-content";
import type { ReportFlag } from "./flagged-shots";
import { positiveFeedbackLabels } from "./flag-details";

export function reportFlagSections(
  flags: ReportFlag[] = [],
  legacyTitle = "Flagged shots",
): ReportBlock[] {
  const sections: ReportBlock[] = [];
  for (const [kind, title] of [
    [undefined, legacyTitle],
    ["miss", "Flagged misses"],
    ["highlight", "Highlights"],
  ] as const) {
    const entries = flags.filter((flag) => flag.flagDetails?.kind === kind);
    if (!entries.length) continue;
    sections.push({ kind: "heading", title, startPage: false });
    for (const flag of entries) {
      const tags =
        flag.flagDetails?.kind === "highlight"
          ? (flag.flagDetails.positiveFeedback ?? [])
          : [];
      const labels = tags
        .map((id) => positiveFeedbackLabels[id])
        .filter(Boolean);
      sections.push({
        kind: "flag",
        flag: labels.length
          ? {
              ...flag,
              metrics: [
                ...(flag.metrics ?? []),
                { label: "Positive feedback", value: labels.join(", ") },
              ],
            }
          : flag,
      });
    }
  }
  return sections;
}
