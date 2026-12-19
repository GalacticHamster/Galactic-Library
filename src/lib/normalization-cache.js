// Two-generation bounded cache for pure string normalization and title derivations.
// Hot hits in the current generation perform a single Map.get() with zero mutation
// (avoiding the V8 OrderedHashMap delete+set churn of strict LRU, which regressed
// matching throughput). Cold entries are dropped in O(1) when the current
// generation reaches maxSize, capping each cache at <= 2 * maxSize entries.
// Caches never store ownership, expiry, permissions, or mutable record objects,
// and remain decoupled from storage.
export const NORMALIZATION_CACHE_LIMIT = 16384;

const stats = { hits: 0, misses: 0, evictions: 0 };
const registries = new Set();

export function createBoundedCache(maxSize = NORMALIZATION_CACHE_LIMIT) {
  const limit = Math.max(1, maxSize);
  let prev = new Map();
  let curr = new Map();
  const rotate = () => {
    if (prev.size) stats.evictions += prev.size;
    prev = curr;
    curr = new Map();
  };
  const entry = {
    get(key) {
      let value = curr.get(key);
      if (value !== undefined) { stats.hits++; return value; }
      value = prev.get(key);
      if (value !== undefined) {
        stats.hits++;
        if (curr.size >= limit) rotate();
        curr.set(key, value);
        return value;
      }
      stats.misses++;
      return undefined;
    },
    set(key, value) {
      if (curr.size >= limit && !curr.has(key)) rotate();
      curr.set(key, value);
      return value;
    },
    get size() { return prev.size + curr.size; },
    get maxSize() { return limit * 2; },
    clear() { prev.clear(); curr.clear(); }
  };
  registries.add(entry);
  return entry;
}

export function getNormalizationCacheStats() {
  let size = 0;
  for (const entry of registries) size += entry.size;
  return { size, maxSizePerGeneration: NORMALIZATION_CACHE_LIMIT, cacheCount: registries.size, hits: stats.hits, misses: stats.misses, evictions: stats.evictions };
}

export function resetNormalizationCaches() {
  for (const entry of registries) entry.clear();
  stats.hits = 0;
  stats.misses = 0;
  stats.evictions = 0;
}
