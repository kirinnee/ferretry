/**
 * A SPEC OR A DESIGN THAT WAITS FOR THE YES, shown in an item that does not ask for it: it is for reading there, and one line leads to the item that
 * asks. So there is one place for the yes, and never two answers. The Board knows that item (`asks` of `onSpec`); it is read only at the press.
 */
import { askReference } from '@ferretry/core-asks/contract/v2';
import { useState } from 'react';
import type { AskRow } from '../../../../contract/index.ts';
import type { AgendaRuntime } from '../../../lib/agenda-runtime.ts';
import { readAsk } from '../../../lib/ask-find.ts';
import type { PlanAsk } from '../../../lib/plan-ask.ts';
import { Button } from '../../../shell.ts';

export function AskedElsewhere({
  runtime,
  plan,
  asks,
  onOpen,
}: {
  readonly runtime: AgendaRuntime;
  readonly plan: PlanAsk;
  /** The item that asks; absent after "Not now", when the yes waits on the page of the task alone. */
  readonly asks: string | undefined;
  /** Goes to an item; absent where the page belongs to a frame that goes on by itself (Answer quickly). */
  readonly onOpen: ((row: AskRow) => void) | undefined;
}) {
  const [press, setPress] = useState<'ready' | 'reading' | 'failed'>('ready');
  const waits = `Version ${String(plan.version)} waits for your yes`;
  if (asks === undefined)
    return (
      <p className="fy-item__line" data-asked-elsewhere="" role="status">
        {`${waits} on the page of &${plan.task}.`}
      </p>
    );
  const open = async (): Promise<void> => {
    setPress('reading');
    try {
      const row = await readAsk(runtime.client, asks);
      setPress('ready');
      onOpen?.(row);
    } catch {
      setPress('failed');
    }
  };
  return (
    <p className="fy-item__line" data-asked-elsewhere={asks} role="status">
      {`${waits} in ${askReference(asks)}.${press === 'failed' ? ' It could not be opened: press again.' : ''}`}{' '}
      {onOpen === undefined ? null : (
        <Button
          busy={press === 'reading'}
          data-open-asking=""
          onClick={() => void open()}
          size="sm"
          type="button"
          variant="secondary"
        >
          {`Open ${askReference(asks)}`}
        </Button>
      )}
    </p>
  );
}
