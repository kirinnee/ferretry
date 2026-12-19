import type { RegisterOp } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { parsePermissionPrompt } from '../../daemon/lib/pane/permission-prompt.ts';

/** The words Claude draws on its status line while it rewrites its context. */
const COMPACTING = /Compacting conversation/u;

/**
 * What an already-masked look at the pane says of the turn, for the two states the transcript cannot tell: Claude is
 * parked on a permission prompt, or it is compacting (the compaction's record is written only when it ends). Any other
 * look says nothing: the transcript decides, and its next line replaces what a look set. Pure.
 */
export function paneRegisters(look: string, at: Instant): readonly RegisterOp[] {
  if (parsePermissionPrompt(look) !== undefined)
    return [{ register: 'turn', value: { state: 'waiting_approval', since: at } }];
  if (COMPACTING.test(look)) return [{ register: 'turn', value: { state: 'compacting', since: at } }];
  return [];
}
