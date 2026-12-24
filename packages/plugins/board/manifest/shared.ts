/** What the manifest fragments of Board share: the capabilities, the audit words and the one task route that also answers under its former path. Not a fragment: the generator lists only `actions/*.actions.ts`. */
import { route } from '@ferretry/kernel/manifest';
import { cap, formerPath } from '../contract/index.ts';

/** A route about one task, and the same route under its former path: one descriptor, so the guard, grant and audit are one. */
export const taskRoute = <const Key extends string>(key: Key, descriptor: Parameters<typeof route>[1]) =>
  [route(key, descriptor), route(formerPath(key), descriptor)] as const;

export const fleetUse = cap('fleet', 'use');
export const fleetConfigure = cap('fleet', 'configure');
export const fleetStart = { ...cap('fleet', 'configure'), promptsAsUse: true } as const;
export const read = { skip: 'a read of tasks and lanes' } as const;
export const taskText = { none: 'tasks are authored text; no pane, page or vault text' } as const;
export const KEYED =
  'keyed by the request id in the board store (`requests`): the same id and body answers the first result';
