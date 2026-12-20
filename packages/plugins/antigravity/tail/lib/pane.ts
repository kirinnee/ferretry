import type { RegisterOp } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import { antigravityAsking } from '../../daemon/lib/screen.ts';

/** How far up from the bottom of a look the live part of agy's screen can sit. */
const LIVE_LINES = 40;

/** Whether an already-masked look shows agy parked on one of its question panels (a file edit, a file creation, a y/n). */
export function paneAsking(look: string): boolean {
  return antigravityAsking(look.replaceAll('\r\n', '\n').split('\n').slice(-LIVE_LINES));
}

/**
 * What an already-masked look at the pane says of the turn, for an agy that runs in a terminal (`channel: typed`): that agy is
 * parked on a question (`asking`), and, on the first look after one that no longer shows it (`wasAsking`), that the turn went
 * on. agy keeps its prompt box while it works, so a look can tell neither a working turn nor an idle one; it says nothing
 * otherwise, and the next look or the Tail's own send proof decides. There is no transcript to read for a pane agy (spike S6),
 * so nothing else could clear the question. Pure.
 */
export function paneRegisters(asking: boolean, wasAsking: boolean, at: Instant): readonly RegisterOp[] {
  if (asking) return [{ register: 'turn', value: { state: 'waiting_approval', since: at } }];
  return wasAsking ? [{ register: 'turn', value: { state: 'working', since: at } }] : [];
}
