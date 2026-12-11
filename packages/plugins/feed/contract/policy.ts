import { cap } from '@ferretry/core-gate/contract';
import type { AuditDeclaration, GuardDeclaration } from '@ferretry/kernel/contract';

/** Reading the feed, and pressing Refresh, are uses of the fleet: the list it feeds is what a runtime picks from. */
export const USE_FLEET = cap('fleet', 'use');

export const SKIP_READ = { skip: 'a read: it changes nothing' } as const satisfies AuditDeclaration;
export const SKIP_REFRESH = {
  skip: 'it reads a public file and keeps a verified copy; nothing a person set changes, and the answer names no one',
} as const satisfies AuditDeclaration;
export const GUARD_NONE = {
  none: 'model ids and release hashes from a public, signed file; no pane, page or vault text',
} as const satisfies GuardDeclaration;
