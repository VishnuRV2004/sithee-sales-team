const words = value => String(value ?? "").normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) || [];

export function prefixSearch(query) {
  const prefixes = words(query);
  if (!prefixes.length) return () => true;
  return (...fields) => {
    const candidates = fields.flatMap(words);
    return prefixes.every(prefix => candidates.some(word => word.startsWith(prefix)));
  };
}
