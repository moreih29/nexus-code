import { useTranslation } from "react-i18next";
import { MAX_READABLE_FILE_SIZE } from "../../../../shared/fs/defaults";
import { openPrivacySettings, useFolderBlocked } from "../../../services/system/privacy";
import { type FileErrorCode, fileErrorMessage } from "../../../utils/file-error";
import { EmptyState } from "../../ui/empty-state";

export function FileLoadError({
  workspaceId,
  filePath,
  errorCode,
}: {
  workspaceId: string;
  filePath: string;
  errorCode: FileErrorCode;
}) {
  const { t } = useTranslation();
  const folder = filePath.slice(0, filePath.lastIndexOf("/")) || "/";
  const blocked = useFolderBlocked(workspaceId, folder, `${errorCode}:`);
  return (
    <EmptyState
      title={fileErrorMessage(errorCode, MAX_READABLE_FILE_SIZE / (1024 * 1024))}
      description={blocked ? t("systemPrivacy.folder") : undefined}
      actionLabel={blocked ? t("systemPrivacy.openSettings") : undefined}
      onAction={() => openPrivacySettings("filesAndFolders")}
      tone="status"
      className="min-h-0"
    />
  );
}
