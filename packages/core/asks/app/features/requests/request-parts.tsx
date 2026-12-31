/**
 * WHAT A REQUEST SAYS AND TAKES in the Inbox without an Agenda, beside its row (`requests-rows.tsx`): why it stands there with its Later (and Put away
 * where the machine allows it), and, under the list, the folds of what was put off and what ended lately. Neither fold is in the count.
 */
import { plainWords } from '@ferretry/std';
import { Button } from '@ferretry/app/ui';
import { useState } from 'react';
import type { AskRow } from '../../../contract/v2/index.ts';
import { answerReasonOf } from '../asks/asks-api.ts';
import { sinceLabel, untilLabel } from '../asks/asks-model.ts';
import { whoAsks } from './requests-who.ts';
import type { RequestRowsView } from './use-request-rows.ts';

/** One act at a time, and the machine's sentence when it said no. */
function useAct(): {
  readonly busy: boolean;
  readonly failed: string | null;
  readonly act: (run: () => Promise<void>) => void;
} {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const act = (run: () => Promise<void>): void => {
    setBusy(true);
    setFailed(null);
    run().then(
      () => setBusy(false),
      (error: unknown) => {
        setBusy(false);
        setFailed(answerReasonOf(error));
      },
    );
  };
  return { busy, failed, act };
}

function Refused({ words }: { readonly words: string | null }) {
  return words === null ? null : (
    <span className="text-cell text-err" data-request-failed="" role="alert">
      {words}
    </span>
  );
}

/** Why it stands there, and the quiet acts on it. */
export function RequestAbout({ row, view }: { readonly row: AskRow; readonly view: RequestRowsView }) {
  const { busy, failed, act } = useAct();
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {row.summary === undefined ? null : (
        <p className="m-0 min-w-0 break-words text-cell leading-base text-muted">{row.summary}</p>
      )}
      <div className="flex flex-wrap items-start gap-2">
        <Button data-request-later="" disabled={busy} onClick={() => act(() => view.later(row.id))} variant="secondary">
          Later
        </Button>
        {row.putAway === true ? (
          <Button
            data-request-put-away=""
            disabled={busy}
            onClick={() => act(() => view.putAway(row.id))}
            variant="secondary"
          >
            Put away
          </Button>
        ) : null}
      </div>
      <Refused words={failed} />
    </div>
  );
}

const FOLDED = 'flex min-w-0 flex-col gap-1 border-t border-border py-2';
const QUIET = 'm-0 min-w-0 break-words text-cell leading-base text-muted';

function Parked({ row, view }: { readonly row: AskRow; readonly view: RequestRowsView }) {
  const { busy, failed, act } = useAct();
  return (
    <li className={FOLDED} data-request={row.id} data-request-state="later">
      <span className="min-w-0 break-words text-cell font-medium text-fg">{plainWords(row.title)}</span>
      <p className={QUIET}>
        {[
          whoAsks(row, view.names),
          row.snoozedUntil === undefined ? undefined : `Back ${untilLabel(row.snoozedUntil, new Date())}`,
        ]
          .filter(part => part !== undefined)
          .join(' · ')}
      </p>
      <div>
        <Button
          data-request-bring-back=""
          disabled={busy}
          onClick={() => act(() => view.bringBack(row.id))}
          variant="secondary"
        >
          Bring back
        </Button>
      </div>
      <Refused words={failed} />
    </li>
  );
}

/** The Requests put off, and the ones that ended lately with what they said: closed until pressed. */
export function RequestFolds({ view }: { readonly view: RequestRowsView }) {
  const { read } = view;
  if (read.status !== 'ready') return null;
  return (
    <>
      {read.later.length === 0 ? null : (
        <details className="min-w-0" data-requests-later="">
          <summary className="cursor-pointer py-3 text-cell text-muted">Later ({read.later.length})</summary>
          <ul className="m-0 flex min-w-0 list-none flex-col p-0">
            {read.later.map(row => (
              <Parked key={row.id} row={row} view={view} />
            ))}
          </ul>
        </details>
      )}
      {read.ended.length === 0 ? null : (
        <details className="min-w-0" data-requests-ended="">
          <summary className="cursor-pointer py-3 text-cell text-muted">Done ({read.ended.length})</summary>
          <ul className="m-0 flex min-w-0 list-none flex-col p-0">
            {read.ended.map(row => (
              <li className={FOLDED} data-request={row.id} data-request-state="ended" key={row.id}>
                <span className="min-w-0 break-words text-cell font-medium text-fg">{plainWords(row.title)}</span>
                <p className={QUIET}>
                  {[
                    whoAsks(row, view.names),
                    row.state === 'answered' ? 'Answered' : 'Ended',
                    sinceLabel(row.at, new Date()),
                  ]
                    .filter(part => part !== undefined && part !== '')
                    .join(' · ')}
                </p>
                {row.summary === undefined ? null : <p className={QUIET}>{row.summary}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {read.unreadable === 0 ? null : (
        <p className="m-0 text-cell leading-base text-err" data-requests-unread="" role="alert">
          {read.unreadable === 1 ? '1 request' : `${String(read.unreadable)} requests`} could not be read by this app.
        </p>
      )}
    </>
  );
}
