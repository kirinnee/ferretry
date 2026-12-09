/**
 * "PERSONAL / WORK" for ONE login: a compact two-way choice that says whose sign-in this is, so Ferretry knows which logins it
 * may ever move ferrets between. Nothing is chosen until the person presses one, and a login nobody marked is left unmarked
 * (it is never moved on its own): saying nothing is allowed and the page never waits for it. A press writes the one `pool` key
 * of that login's file through the port; a refusal is said on the spot and the choice stays as it was. A login with no file of
 * its own to write to draws nothing. It is radios, never a button that answers the page: the footer's Next stays the one primary.
 */
import { SegmentedChoice, type SegmentedChoiceOption } from '@ferretry/app/ui';
import { type LoginPool, LoginPoolSchema } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useEffect, useState } from 'react';
import type { PoolFiles } from './pool-files.ts';

const OPTIONS: readonly SegmentedChoiceOption<LoginPool | ''>[] = [
  { value: 'personal', label: 'Personal' },
  { value: 'work', label: 'Work' },
];

const HELD = 'Waiting for your confirmation in Settings › Configuration files. It takes effect once you confirm.';

type Reading =
  | { readonly kind: 'reading' }
  | { readonly kind: 'none' }
  | { readonly kind: 'ready'; readonly pool?: LoginPool };

export function PoolChoice({
  loginId,
  name,
  pools,
}: {
  readonly loginId: string;
  /** What the choice is about, for a person and a screen reader: "Claude Code · me@example.com". */
  readonly name: string;
  readonly pools: PoolFiles;
}): ReactNode {
  const [reading, setReading] = useState<Reading>({ kind: 'reading' });
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    pools.read(loginId).then(
      pool =>
        current &&
        setReading(pool === null ? { kind: 'none' } : { kind: 'ready', ...(pool === undefined ? {} : { pool }) }),
      // A file that cannot be read is a login we cannot mark: say nothing and leave the page alone.
      () => current && setReading({ kind: 'none' }),
    );
    return () => {
      current = false;
    };
  }, [pools, loginId]);

  if (reading.kind !== 'ready') return null;
  const { pool } = reading;

  const choose = (next: LoginPool | ''): void => {
    const parsed = LoginPoolSchema.safeParse(next);
    if (!parsed.success || busy) return;
    setBusy(true);
    setNote(null);
    pools.set(loginId, parsed.data).then(
      outcome => {
        setBusy(false);
        if (outcome === 'held') setNote(HELD);
        else setReading({ kind: 'ready', pool: parsed.data });
      },
      (cause: unknown) => {
        setBusy(false);
        setNote(cause instanceof Error && cause.message !== '' ? cause.message : 'This could not be saved.');
      },
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-1" data-pool-row={loginId}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="min-w-0 break-words text-ui text-fg">{name}</span>
        <SegmentedChoice
          className="shrink-0"
          data-pool-choice={loginId}
          label={`${name}: personal or work`}
          layout="fit"
          onChange={choose}
          options={OPTIONS}
          value={pool ?? ''}
        />
      </div>
      <p className="m-0 text-cell text-muted" data-pool-state={pool ?? 'unset'}>
        {pool === undefined ? 'Not marked personal or work' : pool === 'personal' ? 'Marked personal' : 'Marked work'}
      </p>
      {note === null ? null : (
        <p className="m-0 text-cell text-warn" data-pool-note="" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
