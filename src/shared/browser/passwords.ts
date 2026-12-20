import { z } from "zod";

export const SAVED_LOGINS_MAX = 5000;
export const SAVED_LOGIN_USERNAME_MAX = 320;
export const SAVED_LOGIN_PASSWORD_MAX = 1000;

export const SavedLoginSchema = z.object({
  id: z.string(),
  profile: z.string(),
  origin: z.string(),
  username: z.string(),
});
export type SavedLogin = z.infer<typeof SavedLoginSchema>;

export const TabLoginsSchema = z.object({
  form: z.boolean(),
  locked: z.boolean(),
  logins: z.array(SavedLoginSchema),
});
export const SavedLoginListSchema = z.object({
  locked: z.boolean(),
  logins: z.array(SavedLoginSchema),
});
export type SavedLoginList = z.infer<typeof SavedLoginListSchema>;

export type TabLogins = z.infer<typeof TabLoginsSchema>;

export function loginOrigin(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}
