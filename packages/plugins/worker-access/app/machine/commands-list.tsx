/** What ran on one computer: whole commands, live terminals and web pages, newest first. What looks like a key was hidden before it was written down. */
import { viewerTime } from '@ferretry/app';
import { Button } from '@ferretry/app/ui';
import { instantFromEpochMs } from '@ferretry/std';
import { useState } from 'react';
import { type CommandRow, commandLine } from '../../contract/index.ts';
import { sentenceOf, type WorkerAccessClient, workerAccessApi } from '../lib/yes.ts';

const rowWords = ({ command, terminal, page }: CommandRow): string => {
  if (terminal !== undefined) return `A live terminal, ${terminal}`;
  return page === undefined ? commandLine(command) : `A web page at ${page}`;
};

const endWords = ({ end, page }: CommandRow): string => {
  if (page !== undefined && end?.kind === 'ended') return 'closed';
  if (end === undefined)
    return page === undefined ? 'still runs, or its end was not written' : 'open, or its end was not written';
  if (end.kind === 'refused') return page === undefined ? 'did not run' : 'did not open';
  if (end.kind === 'lost') return 'the link was lost, its end is not known';
  return end.code === null ? `ended by ${end.signal ?? 'a signal'}` : `exit ${end.code}`;
};

export function CommandsList({ client, worker }: { readonly client: WorkerAccessClient; readonly worker: string }) {
  const [rows, setRows] = useState<readonly CommandRow[] | null>(null);
  const [more, setMore] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const read = async (before?: string): Promise<void> => {
    setFailure(null);
    try {
      const answer = await workerAccessApi(client).commands({
        params: { worker },
        ...(before === undefined ? {} : { query: { before } }),
      });
      setRows(known => (before === undefined ? answer.rows : [...(known ?? []), ...answer.rows]));
      setMore(answer.more);
    } catch (cause) {
      setFailure(sentenceOf(cause, ''));
    }
  };
  const last = rows?.at(-1)?.run;
  return (
    <details
      data-worker-commands=""
      onToggle={event => {
        if (event.currentTarget.open) void read();
      }}
    >
      <summary className="min-h-[44px] cursor-pointer py-2 text-ui text-muted">Commands that ran here</summary>
      {failure === null ? null : (
        <p role="alert" className="m-0 break-words text-ui text-err">
          {failure}
        </p>
      )}
      {rows === null ? null : rows.length === 0 ? (
        <p className="m-0 pb-2 text-ui text-muted">None yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {rows.map(row => (
            <li
              key={row.run}
              className="flex min-w-0 flex-col gap-0.5 border-t border-border-soft py-2"
              data-worker-command={row.run}
            >
              <code className="min-w-0 whitespace-pre-wrap break-words font-mono text-cell text-fg">
                {rowWords(row)}
              </code>
              <span className="text-meta text-faint">
                {row.ferretName} · {viewerTime(instantFromEpochMs(row.at))} · {endWords(row)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {more && last !== undefined ? (
        <Button type="button" variant="quiet" onClick={() => void read(last)}>
          Show older
        </Button>
      ) : null}
      <p className="m-0 pb-2 text-meta text-faint">
        What looks like a key or a password is hidden. One that looks like an ordinary word is not. What was typed in a
        live terminal is not kept, and of a web page only the site it was opened at.
      </p>
    </details>
  );
}
