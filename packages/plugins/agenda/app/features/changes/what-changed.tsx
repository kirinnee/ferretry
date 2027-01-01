/**
 * "WHAT CHANGED" on an ask's page (Work wiring E20b): the shell's one drawing of it (`ChangesSince`), over this half's reads of a topic
 * or an agenda and the version its last rewrite replaced (`lib/what-changed.ts`).
 */

import { diffBlocks } from '@ferretry/core-asks/contract/v2';
import { type ComponentProps, useMemo } from 'react';
import type { AgendaRuntime } from '../../lib/agenda-runtime.ts';
import { type ChangeKind, changesOf } from '../../lib/what-changed.ts';
import { ChangesSince } from '../../shell.ts';
import { useFerretsWordsHere } from '../agenda/merge-cards-here.tsx';

export function WhatChanged({
  runtime,
  kind,
  id,
  version,
  door,
}: {
  readonly runtime: AgendaRuntime;
  readonly kind: ChangeKind;
  readonly id: string;
  /** The ask's version (it moves on EVERY rewrite, premise-only ones too): the control looks again and a diff already open closes. */
  readonly version?: string;
  /** The page's own way in ("…" on top), in place of the control's button. */
  readonly door?: ComponentProps<typeof ChangesSince>['door'];
}) {
  const { client } = runtime;
  const whose = useFerretsWordsHere();
  return (
    <ChangesSince
      compare={diffBlocks}
      id={id}
      reads={useMemo(() => changesOf(client, kind, id), [client, kind, id])}
      subject={`${kind}:${id}`}
      {...whose}
      {...(version === undefined ? {} : { version })}
      {...(door === undefined ? {} : { door })}
    />
  );
}
