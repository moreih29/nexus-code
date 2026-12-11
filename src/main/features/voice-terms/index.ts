import type { RemoteAccountState } from "../../../shared/remote/account";
import type { SetVoiceTermsArgs, VoiceTermList } from "../../../shared/remote/voice";
import { type VoiceCollectOptions, VoiceTermCollector } from "./collector";

export function voiceCollector(
  options: VoiceCollectOptions | undefined,
  userData: string,
  account: { state(): RemoteAccountState },
  voice: {
    terms(): Promise<VoiceTermList>;
    setTerms(list: SetVoiceTermsArgs): Promise<VoiceTermList>;
  },
): VoiceTermCollector | null {
  if (!options) return null;
  const collector = new VoiceTermCollector({
    ...options,
    userData,
    signedIn: () => account.state().status === "signed-in",
    list: () => voice.terms(),
    save: (list) => voice.setTerms(list),
  });
  collector.start();
  return collector;
}
