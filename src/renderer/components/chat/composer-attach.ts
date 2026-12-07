import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { isWindowsLongPath } from "../../../shared/fs/picked-attachment";
import { watchFileDrop } from "../../services/chat/file-drop";
import type { ImageBlock } from "../../services/chat/model";
import { base64Of, prepareLongPathAttachment } from "../../services/chat/picked-attachment";
import { showToast } from "../ui/toast";
import type { ComposerAttachment } from "./composer-draft";

const MAX_IMAGE_BYTES = 3_750_000;
const MAX_ATTACH_BYTES = 20 * 1024 * 1024;

let nextAttachmentId = 1;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function useAttachFiles({
  local,
  setImages,
  setFiles,
}: {
  local: boolean;
  setImages: Dispatch<SetStateAction<ImageBlock[]>>;
  setFiles: Dispatch<SetStateAction<ComposerAttachment[]>>;
}) {
  const { t } = useTranslation();
  const [readingAttachments, setReadingAttachments] = useState(false);
  const attachmentReads = useRef(0);
  const addFiles = useCallback(
    async (picked: Iterable<File>) => {
      const added: ImageBlock[] = [];
      const attached: ComposerAttachment[] = [];
      const windows = window.host.platform === "win32";
      const sources = Array.from(picked, (file) => ({
        file,
        path: local || windows ? window.files.getPathForFile(file) || undefined : undefined,
      }));
      const readingLongPaths = windows && sources.some(({ path }) => isWindowsLongPath(path));
      if (readingLongPaths) {
        attachmentReads.current += 1;
        setReadingAttachments(true);
      }
      try {
        for (const { file: original, path: pickedPath } of sources) {
          const path = local ? pickedPath : undefined;
          const image = IMAGE_TYPES.has(original.type);
          let file = original;
          let unbufferedSize: number | undefined;
          if (windows && isWindowsLongPath(pickedPath)) {
            try {
              const prepared = await prepareLongPathAttachment(
                original,
                image ? MAX_IMAGE_BYTES : 0,
                window.files.readPickedAttachment,
              );
              if (prepared.image) {
                added.push({ mediaType: original.type, data: prepared.image });
                continue;
              }
              ({ file, unbufferedSize } = prepared);
            } catch {
              showToast({
                kind: "error",
                message: t("chat.composer.file_read_failed", { name: original.name }),
              });
              continue;
            }
          } else if (image && file.size <= MAX_IMAGE_BYTES) {
            added.push({ mediaType: file.type, data: await base64Of(file) });
            continue;
          }
          if (!path && (unbufferedSize ?? file.size) > MAX_ATTACH_BYTES) {
            showToast({
              kind: "warning",
              message: t("chat.composer.file_too_large", { name: file.name }),
            });
            continue;
          }
          attached.push({ id: nextAttachmentId++, file, path, unbufferedSize });
        }
        if (added.length > 0) setImages((prev) => [...prev, ...added]);
        if (attached.length > 0) setFiles((prev) => [...prev, ...attached]);
      } finally {
        if (readingLongPaths) {
          attachmentReads.current -= 1;
          if (attachmentReads.current === 0) setReadingAttachments(false);
        }
      }
    },
    [t, local, setImages, setFiles],
  );
  return { addFiles, readingAttachments, attachmentReads };
}

export function useFileDrop(
  rootRef: RefObject<HTMLDivElement | null>,
  areaRef: RefObject<HTMLTextAreaElement | null>,
  addFiles: (picked: Iterable<File>) => Promise<void>,
) {
  const [dropArea, setDropArea] = useState<HTMLElement | null>(null);
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    setDropArea(rootRef.current?.closest<HTMLElement>("[data-chat-drop]") ?? rootRef.current);
  }, [rootRef]);
  useEffect(() => {
    if (!dropArea) return;
    return watchFileDrop(dropArea, {
      over: setDropping,
      drop: (dropped) => {
        void addFiles(dropped);
        areaRef.current?.focus();
      },
    });
  }, [dropArea, addFiles, areaRef]);
  return { dropArea, dropping };
}
