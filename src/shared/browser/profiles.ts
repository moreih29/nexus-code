import { z } from "zod";

export const BROWSER_PROFILES_MAX = 12;
export const BROWSER_PROFILE_NAME_MAX = 40;

const PROFILE_ID = /^[a-z0-9]{8}$/;
const PROFILE_PARTITION = /^persist:profile-([a-z0-9]{8})$/;

export const BrowserProfileIdSchema = z.string().regex(PROFILE_ID);

export const BrowserProfileSchema = z.object({
  id: BrowserProfileIdSchema,
  name: z.string().min(1).max(BROWSER_PROFILE_NAME_MAX),
});
export type BrowserProfile = z.infer<typeof BrowserProfileSchema>;

export function profilePartition(id: string): string {
  return `persist:profile-${id}`;
}

export function profileIdOf(partition: string): string | null {
  return PROFILE_PARTITION.exec(partition)?.[1] ?? null;
}

export function newProfileId(taken: readonly string[], random: () => number = Math.random): string {
  for (;;) {
    let id = "";
    while (id.length < 8) id += Math.floor(random() * 36).toString(36);
    if (!taken.includes(id)) return id;
  }
}

export function profileName(name: string): string {
  return name.trim().slice(0, BROWSER_PROFILE_NAME_MAX);
}
