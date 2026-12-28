/**
 * A SPEC OR A DESIGN THAT WAITS FOR THE YES, shown in an item that does not ask for it: it is for reading there, and one line leads to the item that
 * asks. So there is one place for the yes, and never two answers.
 */
import { askReference } from '@ferretry/core-asks/contract/v2';
import { useEffect, useState } from 'react';
import type { AskRow } from '../../../../contract/index.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { findAsking } from '../../../lib/next-plan.ts';
import type { PlanAsk } from '../../../lib/plan-ask.ts';
import { Button } from '../../../shell.ts';

export function AskedElsewhere({
  runtime,
  plan,
  onOpen,
}: {
  readonly runtime: AgendaRuntime;
  readonly plan: PlanAsk;
  /** Goes to an item; absent where the page belongs to a frame that goes on by itself (Answer quickly). */
  readonly onOpen: ((row: AskRow) => void) | undefined;
}) {
  const key = `${plan.kind}:${plan.task}:${String(plan.version)}`;
  const [found, setFound] = useState<{ readonly key: string; readonly row: AskRow | undefined }>();
  const { client } = runtime;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` is the plan
  useEffect(() => {
    let live = true;
    findAsking(client, plan)
      .catch(() => undefined)
      .then(row => {
        if (live) setFound({ key, row });
      });
    return () => {
      live = false;
    };
  }, [client, key]);
  if (found?.key !== key) return null;
  const { row } = found;
  return (
    <p className="fy-item__line" data-asked-elsewhere={row?.id ?? ''} role="status">
      {row === undefined
        ? `Version ${String(plan.version)} waits for your yes on the page of &${plan.task}.`
        : `Version ${String(plan.version)} waits for your yes in ${askReference(row.id)}.`}{' '}
      {row === undefined || onOpen === undefined ? null : (
        <Button data-open-asking="" onClick={() => onOpen(row)} size="sm" type="button" variant="secondary">
          {`Open ${askReference(row.id)}`}
        </Button>
      )}
    </p>
  );
}
