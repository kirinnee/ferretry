/** UNDER ONE COMPUTER in Settings › Machines: what it reaches, who may run commands there now, what ran, and whose yes it takes. */
import { Button, Textarea } from '@ferretry/app/ui';
import { REACHES_MAX } from '@ferretry/plugin-remotes/contract';
import { useCallback, useEffect, useState } from 'react';
import {
  allowsDoing,
  clockTime,
  itselfTold,
  type ViewAnswer,
  WorkerAccessChanged,
  type WorkerCard,
} from '../../contract/index.ts';
import { browserPasskeys, type YesPasskeyPorts } from '../lib/kept-passkey.ts';
import { sayReaches, sentenceOf, type WorkerAccessClient, workerAccessApi } from '../lib/yes.ts';
import { CommandsList } from './commands-list.tsx';
import { LetMeSayYes } from './let-me-say-yes.tsx';

function Reaches({
  client,
  worker,
  passkeys,
  onKept,
}: {
  readonly client: WorkerAccessClient;
  readonly worker: WorkerCard;
  readonly passkeys: () => YesPasskeyPorts;
  readonly onKept: () => void;
}) {
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const save = async (text: string): Promise<void> => {
    const mine = passkeys();
    setBusy(true);
    setFailure(null);
    try {
      const pressed = await sayReaches(client, mine, worker, text.replaceAll(/\s+/gu, ' ').trim());
      if (pressed.kind === 'done') setNext(null);
      else if (pressed.kind !== 'gone') setFailure(pressed.sentence);
      onKept();
    } catch (cause) {
      setFailure(
        sentenceOf(
          cause,
          mine.origin,
          'The passkey was not used, so nothing is changed. Try again, or do it on the device that has the passkey named “Ferretry, worker computers”.',
        ),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid min-w-0 gap-1.5" data-worker-reaches="">
      <span className="text-meta text-faint">What it reaches, in your words</span>
      {next === null ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 break-words text-ui text-fg">
            {worker.reaches === '' ? 'You have not written it. You see it when a ferret asks.' : worker.reaches}
          </span>
          <Button type="button" variant="quiet" onClick={() => setNext(worker.reaches)} data-worker-reaches-change="">
            {worker.reaches === '' ? 'Write it' : 'Change'}
          </Button>
        </div>
      ) : (
        <>
          <Textarea
            aria-label="What it reaches"
            maxLength={REACHES_MAX}
            placeholder="office network, staging database"
            rows={2}
            value={next}
            onChange={event => setNext(event.target.value)}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="quiet" disabled={busy} onClick={() => setNext(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              busy={busy}
              busyLabel="Confirming…"
              onClick={() => void save(next)}
              data-worker-reaches-save=""
            >
              Save with passkey
            </Button>
          </div>
        </>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 break-words text-ui text-err">
          {failure}
        </p>
      )}
    </div>
  );
}

export interface MachinePanelProps {
  readonly client: WorkerAccessClient;
  /** The computer's device id. */
  readonly worker: string;
  readonly passkeys?: () => YesPasskeyPorts;
}

export function MachinePanel({ client, worker, passkeys = browserPasskeys }: MachinePanelProps) {
  const [view, setView] = useState<ViewAnswer | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const read = useCallback(async () => {
    try {
      setView(await workerAccessApi(client).view({ quiet: true }));
      setFailure(null);
    } catch (cause) {
      setFailure(sentenceOf(cause, ''));
    }
  }, [client]);
  useEffect(() => {
    void read();
    return client.subscribe?.(WorkerAccessChanged, () => void read());
  }, [client, read]);

  const end = async (ferret: string): Promise<void> => {
    try {
      await workerAccessApi(client).end({ params: { worker, ferret } });
      await read();
    } catch (cause) {
      setFailure(sentenceOf(cause, ''));
    }
  };

  const mine = view?.workers.find(({ id }) => id === worker);
  const grants = view?.grants.filter(grant => grant.worker === worker) ?? [];
  return (
    <div className="grid min-w-0 gap-3 px-panel pb-3" data-worker-panel={worker}>
      {mine === undefined ? null : (
        <>
          <p className="m-0 text-ui text-muted">
            Ferrets can ask to {allowsDoing(mine.can)} here, as the user{' '}
            <span className="font-semibold text-fg">{mine.user}</span>.
          </p>
          {itselfTold(mine) === undefined ? null : (
            <p className="m-0 text-ui text-warn" data-worker-calls-itself="">
              {itselfTold(mine)}
            </p>
          )}
          {mine.sign === undefined ? null : (
            <p className="m-0 text-ui text-muted" data-worker-sign="">
              Another computer has this name too. This one is <span className="font-mono text-fg">…{mine.sign}</span>.
            </p>
          )}
          {view?.noPages[worker] === undefined ? null : (
            <p className="m-0 break-words text-ui text-muted" data-worker-no-pages="">
              {view.noPages[worker]}
            </p>
          )}
          <Reaches client={client} worker={mine} passkeys={passkeys} onKept={() => void read()} />
        </>
      )}
      {grants.length === 0 ? null : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0" aria-label="May run commands here now">
          {grants.map(grant => (
            <li
              key={grant.ferret}
              className="flex min-w-0 items-center justify-between gap-2"
              data-worker-grant={grant.ferret}
            >
              <span className="min-w-0 break-words text-ui text-fg">
                {grant.ferretName} may {allowsDoing(grant.allows)} here until {clockTime(grant.until)}
              </span>
              <Button
                type="button"
                variant="destructive-quiet"
                onClick={() => void end(grant.ferret)}
                aria-label={`End it for ${grant.ferretName}`}
              >
                End
              </Button>
            </li>
          ))}
        </ul>
      )}
      {failure === null ? null : (
        <p role="alert" className="m-0 break-words text-ui text-err">
          {failure}
        </p>
      )}
      <CommandsList client={client} worker={worker} />
      <details data-worker-yes-from="">
        <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-muted">
          {mine === undefined ? 'Let ferrets ask to run commands here' : 'Let this device say yes'}
        </summary>
        <LetMeSayYes passkeys={passkeys} />
        {mine === undefined ? (
          <p className="m-0 pt-2 text-meta text-faint">
            Then let its worker take commands: <code>fyw install --offer terminal</code> (with a phone there too:{' '}
            <code>android,terminal</code>).
          </p>
        ) : null}
      </details>
    </div>
  );
}
