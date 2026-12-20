import type { RegisterOp } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { antigravityAsking } from '../../daemon/lib/screen.ts';

/** How far up from the bottom of a look the live part of agy's screen can sit. */
const LIVE_LINES = 40;

/**
 * What an already-masked look at the pane says of the turn, for an agy that runs in a terminal (`channel: typed`): the one
 * thing it can say is that agy is parked on one of its question panels (a file edit, a file creation, a y/n). agy keeps its
 * prompt box while it works, so a look can tell neither a working turn nor an idle one; it says nothing then, and the
 * next look or the Tail's own send proof decides. There is no transcript to read for a pane agy (spike S6). Pure.
 */
export function paneRegisters(look: string, at: Instant): readonly RegisterOp[] {
  const lines = look.replaceAll('\r\n', '\n').split('\n').slice(-LIVE_LINES);
  return antigravityAsking(lines) ? [{ register: 'turn', value: { state: 'waiting_approval', since: at } }] : [];
}
