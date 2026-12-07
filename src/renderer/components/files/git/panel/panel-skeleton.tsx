import { useTranslation } from "react-i18next";
import { Skeleton, SkeletonLine } from "../../../ui/skeleton";

export function GitPanelSkeleton({ shown }: { shown: boolean }) {
  const { t } = useTranslation("files");
  return (
    <div className="min-h-0 flex-1">
      {shown ? (
        <Skeleton label={t("git.panel.skeleton.loading")}>
          <SkeletonLine className="h-[82px] rounded-(--radius-raised) border border-border" />
          <div className="flex flex-col gap-1">
            <SkeletonLine className="h-7" />
            {Array.from({ length: 5 }).map((_, index) => (
              <SkeletonLine
                // biome-ignore lint/suspicious/noArrayIndexKey: static skeleton row count.
                key={index}
                className="h-6"
                style={{ opacity: 1 - index * 0.12 }}
              />
            ))}
          </div>
        </Skeleton>
      ) : null}
    </div>
  );
}
