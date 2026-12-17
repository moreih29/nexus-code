import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { DialogHeader } from "../ui/dialog-header";
import type { NotePlace } from "./conversation-chip";
import { ConversationDestinations, useDestinations } from "./send-to-agent";

export function TaskConversationPicker({
  note,
  onClose,
  onSend,
}: {
  note: NotePlace;
  onClose: () => void;
  onSend: (destination: { workspaceId: string; tabId: string }) => void;
}) {
  const { t } = useTranslation("notes");
  const destinations = useDestinations(note.workspaceId, note.noteId, true);
  const [selected, setSelected] = useState<string>();
  const choice = destinations.find(({ session }) => session.key === selected);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      aria-describedby={undefined}
    >
      <DialogHeader title={t("agent.existing")} close />
      <div className="mt-3 flex flex-col gap-3">
        <ConversationDestinations
          destinations={destinations}
          selected={selected}
          onSelect={setSelected}
        />
        <Button
          className="self-end"
          size="sm"
          disabled={!choice}
          onClick={() => {
            if (choice) onSend(choice.session);
          }}
        >
          {t("agent.send")}
        </Button>
      </div>
    </Dialog>
  );
}
