import { useTranslation } from "react-i18next";
import type { ClaudeChoice } from "../../../../shared/notes/summary";
import {
  borrowedClaudeModels,
  useClaudeModelCatalog,
} from "../../../services/chat/claude/model-catalog";
import { claudeModelLabel } from "../../../services/chat/claude/settings-defaults";
import {
  summaryCatalogKey,
  summaryModels,
  summaryProfile,
} from "../../../services/notes/summary-models";
import { useAgentProfilesStore } from "../../../state/stores/agent-profiles";
import { profileName } from "../../agent-profiles/profile-badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsRow } from "../section";

export function ClaudeChoiceRows({
  value,
  disabled,
  onChange,
}: {
  value: ClaudeChoice;
  disabled: boolean;
  onChange: (next: ClaudeChoice) => void;
}) {
  const { t } = useTranslation("notes");
  const config = useAgentProfilesStore((s) => s.config);
  const { profiles, defaultId, profileId, profile } = summaryProfile(config, value);
  const profileKey = summaryCatalogKey(profileId, profile);
  const discovered = useClaudeModelCatalog((catalog) =>
    borrowedClaudeModels(catalog, profileKey, ""),
  );
  const { models, defaultLabel, choices } = summaryModels(profile, discovered);
  return (
    <>
      <SettingsRow label={t("summary.settings.profile")}>
        <Select
          value={profileId}
          disabled={disabled}
          onValueChange={(id) =>
            onChange({ profileId: id === defaultId ? undefined : id, model: undefined })
          }
        >
          <SelectTrigger className="w-44" ariaLabel={t("summary.settings.profile")}>
            <SelectValue>
              {profile ? profileName(profile, t) : t("summary.settings.missingProfile")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {profiles.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {profileName(entry, t)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
      <SettingsRow label={t("summary.settings.model")}>
        <Select
          value={value.model ? `model:${value.model}` : "default"}
          disabled={disabled || !profile}
          onValueChange={(model) =>
            onChange({
              profileId: value.profileId,
              model: model === "default" ? undefined : model.slice("model:".length),
            })
          }
        >
          <SelectTrigger className="w-44" ariaLabel={t("summary.settings.model")}>
            <SelectValue>
              {value.model
                ? (models.find((entry) => entry.value === value.model)?.displayName ??
                  claudeModelLabel(value.model))
                : t("summary.settings.defaultModel")}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="default" description={defaultLabel}>
              {t("summary.settings.defaultModel")}
            </SelectItem>
            {choices.map((entry) => (
              <SelectItem key={entry.value} value={`model:${entry.value}`}>
                {entry.displayName ?? entry.value}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </SettingsRow>
    </>
  );
}
