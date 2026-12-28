const MAX_FILTERS = 32;
const MAX_FILTER_LENGTH = 256;

export function parseSearchFilters(input: string, folders: boolean): string[] | null {
  const filters = [
    ...new Set(
      input
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
  if (filters.length > MAX_FILTERS) return null;
  const valid = filters.every((filter) => {
    const name = folders ? filter.replace(/\/$/, "") : filter;
    return (
      filter.length <= MAX_FILTER_LENGTH &&
      name.length > 0 &&
      !name.includes("\0") &&
      !name.replace(/^\*\./, "").includes("*") &&
      !name.includes("/")
    );
  });
  return valid ? filters : null;
}
