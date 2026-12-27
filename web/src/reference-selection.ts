import type { RefItem } from './types.ts';
function identity(ref: RefItem): string { return ref.assetId ? `asset:${ref.assetId}` : ref.file ? `${ref.kind}:${ref.file}` : `url:${ref.url}`; }
/** Ordered deduplication used by every reference-input entry point. Limit failures are atomic. */
export function mergeReferenceSelection(current: RefItem[], incoming: RefItem[], max: number) {
  const items: RefItem[] = []; const seen = new Set<string>();
  for (const ref of [...current, ...incoming]) { const key = identity(ref); if (!seen.has(key)) { items.push(ref); seen.add(key); } }
  if (items.length > max) return { items: current.slice(), added: 0, overflow: true };
  return { items, added: items.length - new Set(current.map(identity)).size, overflow: false };
}
