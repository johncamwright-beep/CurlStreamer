import { outputIndexSchema } from "./output-index";
import { z } from "zod";

export const positiveFeedbackLabels: Record<string, string> = {
  individual_good_adjustment: "Individual · Good adjustment",
  individual_good_delivery_fix: "Individual · Good delivery fix",
  team_great_communication: "Team · Great communication",
  team_good_line_call: "Team · Good line call",
  team_good_sweep: "Team · Good sweep",
  team_good_weight_judgement: "Team · Good weight judgement",
};
const feedbackIds = Object.keys(positiveFeedbackLabels) as [
  string,
  ...string[],
];
export const flagDetailsSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("miss"),
    output: outputIndexSchema.optional(),
    hasVideo: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("highlight"),
    output: outputIndexSchema.optional(),
    hasVideo: z.boolean().optional(),
    positiveFeedback: z
      .array(z.enum(feedbackIds))
      .max(feedbackIds.length)
      .optional(),
  }),
]);
export type FlagDetails = z.infer<typeof flagDetailsSchema>;
