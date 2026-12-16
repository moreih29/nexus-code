const COPY_SUFFIX_RE = /^([\s\S]+ copy)(?: (\d+))?$/;

function splitStemExt(name: string, isFolder: boolean): { stem: string; ext: string } {
  if (isFolder) return { stem: name, ext: "" };
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

export function incrementFileName(name: string, isFolder = false): string {
  const { stem, ext } = splitStemExt(name, isFolder);

  const copy = COPY_SUFFIX_RE.exec(stem);
  if (!copy) return `${stem} copy${ext}`;
  return `${copy[1]} ${BigInt(copy[2] ?? "1") + 1n}${ext}`;
}
