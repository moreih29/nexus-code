import { profilePartition } from "../../../shared/browser/profiles";
import { ipcContract } from "../../../shared/ipc/contract";
import { ipcOk } from "../../../shared/ipc/result";
import { register, validateArgs } from "../../infra/ipc-router/index";

export interface ProfileData {
  clearStorageData(): Promise<void>;
  clearCache(): Promise<void>;
  clearAuthCache(): Promise<void>;
}

export async function clearProfileData(
  open: (partition: string) => ProfileData,
  id: string,
): Promise<void> {
  const data = open(profilePartition(id));
  await Promise.all([data.clearStorageData(), data.clearCache(), data.clearAuthCache()]);
}

export function registerBrowserProfilesChannel(
  open: (partition: string) => ProfileData,
  forget: (id: string) => void = () => {},
): void {
  register("browserProfiles", {
    call: {
      clear: async (args: unknown) => {
        const { id } = validateArgs(ipcContract.browserProfiles.call.clear.args, args);
        forget(id);
        await clearProfileData(open, id);
        return ipcOk(undefined);
      },
    },
    listen: {},
  });
}
