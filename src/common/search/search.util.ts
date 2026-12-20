export function normalizeSearchTerm(search?: string): string | undefined {
  if (!search) return undefined;
  const trimmed = search.trim().slice(0, 120);
  return trimmed.length > 0 ? trimmed : undefined;
}

export function buildNestedContains(path: string, term: string): Record<string, any> {
  const parts = path.split(".");
  let current: any = { contains: term, mode: "insensitive" };
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    current = { [parts[i]!]: current };
  }
  return current;
}

export function buildTextSearchOr(
  search: string | undefined,
  fields: readonly string[],
): Record<string, any>[] | undefined {
  const term = normalizeSearchTerm(search);
  if (!term || fields.length === 0) return undefined;
  return fields.map((field) => buildNestedContains(field, term));
}
