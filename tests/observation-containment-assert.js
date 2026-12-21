import assert from 'node:assert/strict';
// Presumption of Library Accessibility: unverified observation metadata leaves the
// committed catalog readable (reported through libraryHealth) while every write that
// depends on it is refused.
export async function contained(h, read = 'query') {
  const view = read === 'database' ? await h.writer.getDatabase() : await h.writer.getQueryDatabase();
  assert(view && typeof view.providerItems === 'object', 'committed records remain readable');
  const health = (await h.writer.getCommittedLibraryView()).libraryHealth;
  assert(['observations-unverified', 'repair-pending'].includes(health?.kind), 'the condition is reported');
  await assert.rejects(h.writer.saveOwnershipPolicy({ providers: { kobo: true } }), error => error?.code === 'observation-unverified', 'writes stay refused');
  return view;
}
