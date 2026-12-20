/**
 * One secret's limits, edited in a box over the Secrets card (docs/secrets.md › Per-secret limits).
 *
 * TWO LISTS, ONE LINE EACH: the hosts the secret may be sent to and the programs that may receive it. Empty means any,
 * and the box says so where it is read. Narrowing saves at once; a list that WIDENS is written but held for the owner,
 * and the box says what waits while the tighter limits stay on screen as the ones in effect.
 *
 * A SUGGESTION IS ONLY A SUGGESTION: a known site is offered beside the host list and fills the field when the owner
 * presses it; nothing is applied until they save.
 *
 * THE HONEST LINE IS ON THE SCREEN: a program that can reach any host can still send the value anywhere.
 */
import { ActionButton, Button, Dialog } from '@ferretry/app/ui';
import { useEffect, useId, useState } from 'react';
import type { PutSecretLimitsBody, SecretLimitsView } from '../../../contract/index.ts';

const LIMITS_HONESTY =
  'A program on the list that can reach any host can still send the value anywhere. A host limit stops the machine’s own web calls; a program limit stops the others being given it.';

const lines = (text: string): string[] =>
  text
    .split(/[\n,]/u)
    .map(line => line.trim())
    .filter(line => line !== '');

/** `Sent to api.groq.com · to curl`, or nothing when the secret is not limited. */
export function limitsSummary(limits: SecretLimitsView | undefined): string | undefined {
  if (limits === undefined) return undefined;
  const parts = [
    limits.hosts.length > 0 ? `only to ${limits.hosts.join(', ')}` : undefined,
    limits.programs.length > 0 ? `only for ${limits.programs.join(', ')}` : undefined,
  ].filter(part => part !== undefined);
  return parts.length === 0 ? undefined : `Limited: ${parts.join(' · ')}`;
}

export interface SecretLimitsDialogProps {
  /** What the box is for, as the row reads (the name, and the project or ferret when it is not the machine's); null is closed. */
  readonly name: string | null;
  readonly limits: SecretLimitsView | undefined;
  readonly onClose: () => void;
  /** Saves the limits of the ONE secret the row is (its stored key is the card's to know, not the box's). */
  readonly onSave: (body: PutSecretLimitsBody) => Promise<void>;
}

export function SecretLimitsDialog({ name, limits, onClose, onSave }: SecretLimitsDialogProps) {
  const hostsId = useId();
  const programsId = useId();
  const [hosts, setHosts] = useState('');
  const [programs, setPrograms] = useState('');
  // The fields start from what is IN EFFECT each time the box opens for a secret.
  useEffect(() => {
    setHosts((limits?.hosts ?? []).join('\n'));
    setPrograms((limits?.programs ?? []).join('\n'));
  }, [limits]);
  const suggestion = limits?.suggestedHosts ?? [];
  const field =
    'kt-input mono w-full rounded-control border border-border bg-surface-2 px-2 py-1 text-ui text-fg min-h-[88px]';

  return (
    <Dialog
      open={name !== null}
      onClose={onClose}
      title={`Limits for ${name ?? ''}`}
      width="32rem"
      footer={
        <>
          <Button type="button" className="min-h-[44px]" onClick={onClose}>
            Close
          </Button>
          <ActionButton
            variant="primary"
            className="min-h-[44px]"
            busyLabel="Saving…"
            data-secret-limits-save=""
            onAction={async () => {
              if (name !== null) await onSave({ hosts: lines(hosts), programs: lines(programs) });
            }}
          >
            Save limits
          </ActionButton>
        </>
      }
    >
      <div className="flex flex-col gap-3" data-secret-limits="">
        <p className="m-0 text-cell leading-base text-muted">
          Leave a list empty and the secret may go to any host, or to any program, as it does today.
        </p>
        <label className="flex flex-col gap-1 text-cell font-medium text-fg" htmlFor={hostsId}>
          Hosts it may be sent to
          <textarea
            id={hostsId}
            className={field}
            value={hosts}
            placeholder={'api.example.com\none per line'}
            autoComplete="off"
            spellCheck={false}
            onChange={event => setHosts(event.target.value)}
          />
        </label>
        {suggestion.length > 0 && hosts.trim() === '' && (
          <p className="m-0 text-meta text-muted" data-secret-limits-suggestion="">
            Suggested from the key’s name:{' '}
            <button type="button" className="kt-btn min-h-[44px]" onClick={() => setHosts(suggestion.join('\n'))}>
              Use {suggestion.join(', ')}
            </button>
          </p>
        )}
        <label className="flex flex-col gap-1 text-cell font-medium text-fg" htmlFor={programsId}>
          Programs that may receive it
          <textarea
            id={programsId}
            className={field}
            value={programs}
            placeholder={'curl\n/usr/bin/jq'}
            autoComplete="off"
            spellCheck={false}
            onChange={event => setPrograms(event.target.value)}
          />
        </label>
        <p className="m-0 text-meta leading-base text-faint">{LIMITS_HONESTY}</p>
        {limits?.unreadable === true && (
          <p role="alert" className="m-0 text-meta text-err">
            This secret’s limits file cannot be read, so it is refused until the file is fixed.
          </p>
        )}
        {(limits?.held ?? []).length > 0 && (
          <p role="status" className="m-0 text-meta leading-base text-warn" data-secret-limits-held="">
            Waiting for the owner; the tighter limits above are in effect: {(limits?.held ?? []).join('; ')}
          </p>
        )}
      </div>
    </Dialog>
  );
}
