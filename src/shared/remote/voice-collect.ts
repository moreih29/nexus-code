import { z } from "zod";

export const VoiceCollectStatusSchema = z.object({
  running: z.boolean(),
  pending: z.number().int().nonnegative(),
  lastRun: z
    .object({
      at: z.number().nonnegative(),
      added: z.number().int().nonnegative(),
      error: z.string().max(64).optional(),
    })
    .optional(),
});
export type VoiceCollectStatus = z.infer<typeof VoiceCollectStatusSchema>;

export const RecordDictationArgsSchema = z.object({
  heard: z.string().max(4000),
  sent: z.string().max(20_000),
});
