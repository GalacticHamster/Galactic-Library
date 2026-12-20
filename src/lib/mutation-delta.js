export const MUTATION_DELTA_FORMAT = 1;

function applyMapPatch(current, patch) {
  const next = { ...(current ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

/**
 * Apply a compact worker mutation delta onto the UI's in-memory database copy.
 * If the response is already a full database (legacy callers), return it as-is.
 */
export function applyMutationDelta(database, response) {
  if (!response || typeof response !== 'object') return database;
  if (response.format !== MUTATION_DELTA_FORMAT || !response.delta || typeof response.delta !== 'object') {
    return response;
  }
  const delta = response.delta;
  const next = { ...(database ?? {}) };
  if (Object.hasOwn(delta, 'ownershipPolicy')) next.ownershipPolicy = delta.ownershipPolicy;
  for (const section of [
    'providerProfiles',
    'providers',
    'providerItems',
    'readingStates',
    'readingOrders',
    'contentReviews',
    'titleAliases',
    'ownershipReviews',
    'reminderReviews',
    'companionFeeds'
  ]) {
    if (delta[section] && typeof delta[section] === 'object') {
      next[section] = applyMapPatch(next[section], delta[section]);
    }
  }
  return next;
}
