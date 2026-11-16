/**
 * Decides what to do when a signed-in browser and the account hold drafts.
 * Returns 'none', 'push' (browser to account), 'pull' (account to browser) or
 * 'conflict' (only the user can choose).
 *
 * `sync` is this browser's record of its last save for this account, or null if
 * the local draft was made while signed out.
 */
export function decideMerge({ localJson, localHasContent, serverJson, serverRevision, sync }) {
  if (serverJson === null) return localHasContent ? 'push' : 'none';
  if (localJson === serverJson) return 'none';
  if (sync) {
    if (!sync.dirty) return 'pull';
    return sync.revision === serverRevision ? 'push' : 'conflict';
  }
  return localHasContent ? 'conflict' : 'pull';
}
