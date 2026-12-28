/**
 * Settings › ‹machine› › GitHub: what ferrets may do on GitHub, row by row (natalie's second drawing, Dec 26).
 *
 * WHAT IT SHOWS IS WHAT A FERRET WOULD MEET: every row stands at the word the guard reads (the person's choice, else the row's
 * start value, closed when the file cannot be read), never at a word the file was last given. A press names ONE row and the word
 * it stood at when the person began; what loosens waits for the passkey, and the page says so instead of drawing the new word as
 * if it were in force.
 *
 * Honest about what is not built yet: a row without a question refuses the ferret at "Ask me", and the page says so at the top. What
 * stands allowed for a while comes first, with "Take back". Merge has its own gate and no choice here yet.
 */
import { useAction, useRead } from '@ferretry/app';
import { ConfirmToSee, isStepUpRefusal, Loading, SegmentedChoice } from '@ferretry/app/ui';
import { endpointsClient } from '@ferretry/kernel/manifest';
import { useMemo, useState } from 'react';
import {
  type ActSetting,
  choicesOf,
  GH_GROUPS,
  GH_ROWS,
  GhActsEndpoints,
  type GhActsView,
  type GhRow,
  isLooser,
  ON_NOT_YET,
  ON_NOT_YET_WORDS,
  ON_NOTHING,
  ON_NOTHING_WORDS,
  RISK_WORDS,
  SMALL_LINES,
} from '../../../contract/index.ts';
import { explainFailure } from '../../lib/connect-state.ts';
import type { GitAccountsClient } from '../../shell.tsx';
import { Leaves } from '../leaves/leaves.tsx';

const GH_ACTS_FILE = 'git-accounts.yaml';

const WORDS: Readonly<Record<ActSetting, string>> = { off: 'Off', ask: 'Ask me', on: 'On' };

export interface GhPageProps {
  readonly client: GitAccountsClient;
}

/** One row: its name, a line only where it holds something one would not guess, the words it may stand at, and an amber risk while On. */
function Row({
  row,
  view,
  busy,
  onPick,
}: {
  readonly row: GhRow;
  readonly view: GhActsView;
  readonly busy: boolean;
  readonly onPick: (row: GhRow, setting: ActSetting) => void;
}) {
  const standing = view.rows[row];
  const choices = choicesOf(row);
  const closed = view.damaged && choices.length > 0 && standing === 'off' && GH_ROWS[row].start !== 'off';
  const small = closed ? 'Closed: Ferretry cannot read its GitHub settings file.' : SMALL_LINES[row];
  // Where On does nothing, no amber line says what it would let a ferret do.
  const risk = standing === 'on' && !ON_NOTHING.has(row) ? RISK_WORDS[row] : undefined;
  // A word the row has but the file did not use (a look set to Ask me by hand) is still drawn, so the page never hides what stands.
  // While the file is broken no LOOSER word is offered: the person fixes the file first.
  const broken = view.damaged || view.problem;
  const offered = (choices.includes(standing) ? choices : [...choices, standing]).filter(
    value => value === standing || !broken || !isLooser(standing, value),
  );
  const options = offered.map(value => ({ value, label: WORDS[value] }));
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-3" data-gh-row={row}>
      <div className="min-w-0 flex-1 basis-48">
        <p className="m-0 text-ui text-fg">{GH_ROWS[row].name}</p>
        {small === undefined ? null : <p className="m-0 mt-0.5 text-cell leading-base text-muted">{small}</p>}
        {(ON_NOT_YET.has(row) || ON_NOTHING.has(row)) && !closed ? (
          <p className="m-0 mt-0.5 text-cell leading-base text-muted" data-gh-not-yet={row}>
            {ON_NOTHING.has(row) ? ON_NOTHING_WORDS : ON_NOT_YET_WORDS}
          </p>
        ) : null}
        {risk === undefined ? null : (
          <p className="m-0 mt-0.5 text-cell leading-base text-warn" data-gh-risk={row}>
            {risk}
          </p>
        )}
      </div>
      {choices.length === 0 || closed || options.length < 2 ? (
        <span className="text-ui text-muted" data-gh-word={row}>
          {WORDS[standing]}
        </span>
      ) : (
        <SegmentedChoice
          aria-disabled={busy}
          label={`${GH_ROWS[row].name}: what ferrets may do`}
          layout="fit"
          onChange={setting => {
            if (!busy && setting !== standing) onPick(row, setting);
          }}
          options={options}
          size="sm"
          value={standing}
        />
      )}
    </li>
  );
}

export function GhPage({ client }: GhPageProps) {
  const api = useMemo(() => endpointsClient(GhActsEndpoints, client), [client]);
  const read = useRead(call => api.read(call), [api]);
  const [note, setNote] = useState<string | null>(null);
  const view = read.value;

  const press = useAction(async (row: GhRow, setting: ActSetting) => {
    if (view === undefined || row === 'merge') return;
    setNote(null);
    try {
      const answer = await api.save({ body: { row, setting, etag: view.etag, from: view.rows[row] } });
      read.set(() => answer);
      // A person's own looser press asks for the passkey BEFORE it writes, so it normally comes back applied; a held answer means
      // something else already waited in the file, and the page draws what the answer says is in effect.
      if (answer.outcome === 'pending')
        setNote('That is looser, so it waits for your confirmation. Nothing changed for ferrets yet.');
    } catch (cause) {
      // A row that moved since the page was read is read again, and said so; nothing was written.
      const code = typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
      setNote(
        code === 'config_conflict'
          ? 'These settings changed while you were looking. They are read again; press once more.'
          : isStepUpRefusal(cause)
            ? 'Nothing was changed: looser settings need your passkey.'
            : `Nothing was changed. ${explainFailure(cause)}`,
      );
      await read.refresh();
    }
  });

  const confirm = useAction(async () => {
    if (view === undefined) return;
    try {
      const answer = (await client.call('POST /v1/config/confirm', {
        body: { path: GH_ACTS_FILE, etag: view.etag },
      })) as {
        readonly confirmed?: boolean;
        readonly reason?: string;
      };
      // `confirmed: false` is not a yes: say why, or that the waiting change is another one now.
      setNote(
        answer.confirmed === true ? null : (answer.reason ?? 'The waiting change is another one now. Look again.'),
      );
    } catch (cause) {
      setNote(explainFailure(cause));
    }
    await read.refresh();
  });
  const discard = useAction(async () => {
    if (view === undefined) return;
    try {
      const answer = (await client.call('POST /v1/config/discard', {
        body: { path: GH_ACTS_FILE, etag: view.etag },
      })) as {
        readonly discarded?: boolean;
      };
      setNote(answer.discarded === true ? null : 'The waiting change is another one now. Look again.');
    } catch (cause) {
      setNote(explainFailure(cause));
    }
    await read.refresh();
  });

  if (read.error !== undefined && isStepUpRefusal(read.error))
    return (
      <section className="kt-panel p-panel" role="status" aria-label="GitHub settings need your passkey">
        <ConfirmToSee
          line="This machine wants your passkey before it shows what ferrets may do on GitHub."
          onConfirm={() => void read.reload()}
        />
      </section>
    );
  if (read.error !== undefined && view === undefined)
    return (
      <section className="kt-panel p-panel" role="status" aria-label="GitHub settings unavailable">
        <h3 className="m-0 text-row font-semibold text-fg">GitHub settings unavailable</h3>
        <p className="mb-0 mt-1 text-cell leading-base text-muted">
          This browser could not read them: {explainFailure(read.error)} Ferrets are held to the start values until it
          can.
        </p>
      </section>
    );
  if (view === undefined) return <Loading kind="page" label="Reading what ferrets may do on GitHub…" />;

  const busy = press.busy || confirm.busy || discard.busy;
  return (
    <section
      className="kt-panel flex flex-col gap-3 p-panel"
      aria-label="What ferrets may do on GitHub"
      data-testid="gh-acts"
    >
      <p className="m-0 text-cell leading-base text-muted">
        What ferrets may do with Ferretry’s own <span className="mono">gh</span>.
        <br />
        “Ask me” sends you a question first.
      </p>
      <details className="min-w-0 text-cell leading-base text-muted" data-testid="gh-acts-how">
        <summary className="cursor-pointer">How this works</summary>
        <p className="m-0 mt-2">
          Ask me: Allow once lets that one command through. Everyday commands can also be allowed for an hour or for
          today. What has no question yet is refused, and the ferret is told to ask you. Making a row looser asks for
          your passkey.
        </p>
        <p className="m-0 mt-2" data-testid="gh-acts-scope">
          These settings are for Ferretry’s own <span className="mono">gh</span>. A <span className="mono">gh</span>{' '}
          that a ferret starts with your own GitHub sign-in on this computer is not stopped by them.
        </p>
      </details>
      {view.damaged ? (
        <p className="m-0 text-ui text-err" role="alert" data-testid="gh-acts-damaged">
          Ferretry cannot read config/git-accounts.yaml, so every row that changes something on GitHub is closed. Fix
          the file and they stand at their words again.
        </p>
      ) : view.problem ? (
        <p className="m-0 text-ui text-warn" role="status" data-testid="gh-acts-problem">
          config/git-accounts.yaml does not check. The version before it stands, and no row is looser than it was.
        </p>
      ) : null}
      {view.waiting.length === 0 ? null : (
        <div
          className="flex flex-col gap-2 rounded-md border border-border p-3"
          role="status"
          data-testid="gh-acts-waiting"
        >
          <p className="m-0 text-ui text-fg">
            Waiting for you. Confirm puts ALL of the waiting file into effect, not only these:
          </p>
          <ul className="m-0 pl-4 text-cell leading-base text-muted">
            {view.waiting.map(sentence => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
          <div className="flex gap-2">
            <button className="kt-btn kt-btn-primary" disabled={busy} onClick={() => void confirm.run()} type="button">
              Confirm
            </button>
            <button className="kt-btn" disabled={busy} onClick={() => void discard.run()} type="button">
              Discard
            </button>
          </div>
          <p className="m-0 text-cell leading-base text-faint">Discard drops everything that waits in the file.</p>
        </div>
      )}
      {note === null ? null : (
        <p className="m-0 text-ui text-muted" role="status" data-testid="gh-acts-note">
          {note}
        </p>
      )}
      <Leaves client={client} />
      {GH_GROUPS.map(group => (
        <div key={group.id} data-gh-group={group.id}>
          <h4 className="m-0 text-cell font-semibold uppercase tracking-wide text-muted">{group.title}</h4>
          <ul className="m-0 list-none p-0 [&>li+li]:border-t [&>li+li]:border-border">
            {group.rows.map(row => (
              <Row
                busy={busy}
                key={row}
                onPick={(each, setting) => void press.run(each, setting)}
                row={row}
                view={view}
              />
            ))}
          </ul>
        </div>
      ))}
      <p className="m-0 text-cell leading-base text-faint">
        Not a setting, never possible: showing your GitHub key, changing who may work on a repository or its rules.
      </p>
    </section>
  );
}
