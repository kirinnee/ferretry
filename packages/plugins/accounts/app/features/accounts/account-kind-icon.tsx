import type { ReactNode } from 'react';
import type { AccountKind } from '../../../contract/routes/index.ts';
import { Globe, KeyRound, ListChecks, StickyNote, Timer } from '../../shell.tsx';
import { kindWords } from '../../lib/account-organise.ts';

const ICONS = {
  login: Globe,
  'api-key': KeyRound,
  authenticator: Timer,
  'recovery-codes': ListChecks,
  'secure-note': StickyNote,
  'ssh-key': KeyRound,
} as const;

/** The mark in front of an account's name: one shape per kind, with the kind in words for a screen reader. */
export function KindIcon({ kind, size = 16 }: { readonly kind: AccountKind; readonly size?: number }): ReactNode {
  const Icon = ICONS[kind];
  return (
    <span
      className="inline-flex shrink-0 text-muted"
      data-accounts-kind-icon={kind}
      role="img"
      aria-label={kindWords(kind)}
    >
      <Icon aria-hidden="true" size={size} />
    </span>
  );
}
