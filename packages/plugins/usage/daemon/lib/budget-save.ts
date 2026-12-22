import { ApiError, type ApiRequest, type ApiResponse, type ConfigPort, jsonResponse } from '@ferretry/kernel/contract';
import { type BudgetSaveAnswer, BudgetSaveSchema, USAGE_CONFIG } from '../../contract/index.ts';
import { parseBody } from './body.ts';

/** What the save needs of the kernel: this plugin's own `usage.yaml`, through the one writer. */
export type BudgetSaveConfig = Pick<ConfigPort, 'etag' | 'file' | 'fileState' | 'writeAsOwner'>;

/**
 * `PATCH /v1/usage/budget`: the person's own save of ONE login's budget, or of the time zone (docs/config-files.md, rule 3).
 *
 * Only the named login (or the zone) is sent to the writer, as the owner's patch, merged ONE level into `budgets`: the login's
 * whole entry is the unit, made to the version in effect AND to a change that waits in the same file, so
 * - a login nobody named never moves (a ferret's waiting raise for another login stays waiting: the waiting text takes the
 *   person's login too, so it has a NEW etag, and the etag read before the save confirms nothing);
 * - the login the person names replaces a waiting change of that same login (their newer word wins: decided by jamila), and
 *   the answer says so;
 * - what loosens is judged by Gate's own judge exactly as `PUT /v1/config/file` asks it (the same writer), so a caller that
 *   may not loosen gets the change HELD, never put into effect; a ferret and a warden never reach this code (a person route).
 * The answer is the version IN EFFECT afterwards, never the text on disk.
 */
export function budgetSave(config: BudgetSaveConfig): (request: ApiRequest) => Promise<ApiResponse> {
  return async request => {
    const body = await parseBody(request, BudgetSaveSchema);
    const before = config.fileState(USAGE_CONFIG);
    // A file that does not check is never patched: a patch of a key it got wrong would REPAIR the text, and whatever else that
    // text says (a ferret's loosening that was never held, because it was invalid) would be judged as the person's own change
    // and put into effect with their yes. The kernel's own writer is the place that closes this for every caller (PR 4234);
    // this route does not add a door to it meanwhile.
    if (before.state === 'invalid')
      throw new ApiError(
        422,
        'usage.yaml does not check, so nothing was written: fix it first in Settings › Files (or fy config show usage.yaml)',
        'config_invalid',
      );
    const change =
      'login' in body
        ? { patch: { budgets: { [body.login]: body.budget ?? undefined } }, within: ['budgets'] }
        : { patch: { timeZone: body.timeZone } };
    const outcome = await config.writeAsOwner(
      USAGE_CONFIG,
      undefined,
      change,
      body.etag === undefined ? {} : { ifMatch: body.etag },
    );
    if (outcome.kind === 'conflict')
      throw new ApiError(
        409,
        'usage.yaml changed since it was read; read it again and redo the change',
        'config_conflict',
      );
    if (outcome.kind === 'refused') {
      const said = outcome.issues.map(issue => issue.message).join('; ');
      throw new ApiError(
        422,
        `usage.yaml does not check${said === '' ? '' : ` (${said})`}; nothing was written`,
        'config_invalid',
      );
    }
    const after = config.fileState(USAGE_CONFIG);
    const waiting = after.state === 'held' ? after.sentences : [];
    const inEffect = config.file(USAGE_CONFIG);
    const answer: BudgetSaveAnswer = {
      outcome: outcome.kind === 'held' ? 'pending' : 'applied',
      etag: outcome.etag,
      budgets: inEffect?.budgets ?? {},
      ...(inEffect?.timeZone === undefined ? {} : { timeZone: inEffect.timeZone }),
      waiting: [...waiting],
      // What the person's word took out of a waiting change: its sentences that no longer wait.
      replaced: before.state === 'held' ? before.sentences.filter(sentence => !waiting.includes(sentence)) : [],
      problem: after.state === 'invalid',
    };
    return jsonResponse(answer);
  };
}
