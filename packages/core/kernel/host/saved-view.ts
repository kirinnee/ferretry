import type { Redaction, SavedRedaction } from '../contract/bound.ts';
import { ApiError } from '../contract/http.ts';

const unavailable = (): ApiError =>
  new ApiError(503, 'Masking is unavailable, so nothing is shown.', 'redaction_unavailable');

/**
 * The saved-secrets view the host hands every plugin. It is always offered, because a plugin builds before the vault is
 * bound: it asks the bound redaction when it is used. A redaction with no saved view answers with its own masks and no
 * version (`unversioned`: an index made under it is built once and kept).
 */
export const savedView = (current: () => Redaction | undefined): SavedRedaction => ({
  read: async fn => {
    const bound = current();
    if (bound === undefined) throw unavailable();
    return await (bound.saved ?? bound).read(fn);
  },
  version: async () => {
    const bound = current();
    if (bound === undefined) throw unavailable();
    return (await bound.saved?.version()) ?? 'unversioned';
  },
});
