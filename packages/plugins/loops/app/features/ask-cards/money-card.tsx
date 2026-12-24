/** Money recovery belongs on the stop itself. Results and typed words live above every reread. */
import { Button } from '@ferretry/app/ui';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { type ReactNode, useRef, useState } from 'react';
import type { MoneyRecovery, MoneyRecoveryRun } from '../../../contract/money-recovery.ts';
import { MoneyRecoverySchema } from '../../../contract/money-recovery.ts';
import { useLiveRead } from '../../hooks/use-live-read.ts';
import { knownNotSent, refusalWords } from '../../lib/ask-words.ts';
import { holdRequest, MAX_HOLD_WORDS } from '../../lib/hold-request.ts';
import { continueMoneyRun, moneyPress, type MoneyPress } from '../../lib/money-recovery.ts';
import './ask-cards.css';

type Client = Pick<PluginClient, 'call'>;
interface Outcome {
  readonly kind: 'allowed' | 'half' | 'refused' | 'unknown' | 'done';
  readonly words: string;
}
interface Kept {
  readonly words: string;
  readonly outcome?: Outcome;
  readonly confirming?: boolean;
  readonly busy?: boolean;
}
const EMPTY: Kept = { words: '' };
const result = (outcome: Outcome | undefined) =>
  outcome === undefined ? null : (
    <p
      className={
        outcome.kind === 'refused' || outcome.kind === 'unknown' || outcome.kind === 'half'
          ? 'fy-ask-card__refused'
          : 'fy-ask-card__line'
      }
      data-money-outcome={outcome.kind}
      role={outcome.kind === 'done' || outcome.kind === 'allowed' ? 'status' : 'alert'}
    >
      {outcome.words}
    </p>
  );
const taskChoice = async (
  client: Client,
  run: MoneyRecoveryRun,
  choice: 'new-spec' | 'drop',
  words: string,
  id: string,
) => {
  const headers = { 'x-fy-request-id': id };
  if (run.hold !== undefined)
    return await client.call('POST /v1/board/tasks/:taskId/hold', {
      params: { taskId: run.task },
      body: holdRequest(run.hold.ask, choice, words),
      headers,
    });
  if (choice === 'new-spec')
    return await client.call('POST /v1/board/tasks/:taskId/supersede', {
      params: { taskId: run.task },
      body: { words: words.trim() || 'Write a new spec after this money stop.' },
      headers,
    });
  return await client.call('POST /v1/board/tasks/:taskId', {
    params: { taskId: run.task },
    body: { action: 'drop', reason: words.trim() || 'Drop this task after its money stop.' },
    headers,
  });
};

export function MoneyCard({ client, stopKey }: { readonly client: Client; readonly stopKey: string }): ReactNode {
  const { state, reload } = useLiveRead(
    async () =>
      MoneyRecoverySchema.parse(
        await client.call('GET /v1/rounds/money-stops/:key', { params: { key: stopKey }, quiet: true }),
      ),
    [client, stopKey],
  );
  const [kept, setKept] = useState<Record<string, Kept>>({});
  const busy = useRef(new Set<string>());
  const presses = useRef(new Map<string, MoneyPress>());
  const update = (task: string, part: Partial<Kept>) =>
    setKept(before => ({ ...before, [task]: { ...(before[task] ?? EMPTY), ...part } }));

  const choose = async (
    run: MoneyRecoveryRun,
    choice: 'continue' | 'new-spec' | 'drop' | 'detach',
    member?: string,
  ) => {
    if (busy.current.has(run.task)) return;
    const held = kept[run.task] ?? EMPTY;
    if (choice === 'drop' && !held.confirming) {
      update(run.task, { confirming: true });
      return;
    }
    busy.current.add(run.task);
    update(run.task, { busy: true, confirming: false, outcome: undefined });
    let press = presses.current.get(run.task);
    try {
      if (choice === 'continue') {
        if (press === undefined) {
          press = moneyPress(run, held.words);
          presses.current.set(run.task, press);
        }
        if (run.state === 'allowed') press.allowed = true;
        const next = await continueMoneyRun(client, press, () =>
          update(run.task, { outcome: { kind: 'allowed', words: 'More money is allowed. Sending the next step…' } }),
        );
        update(run.task, {
          outcome: {
            kind: 'done',
            words: next === 'started' ? 'The rounds go on.' : 'More rounds was sent. The lead starts the rounds again.',
          },
        });
      } else if (choice === 'detach') {
        if (run.money === undefined || member === undefined)
          throw new Error('Read this ferret’s current money choice again.');
        await client.call('POST /v1/rounds/:task/money/detach', {
          params: { task: run.task },
          body: {
            generation: run.money.generation,
            version: run.money.version,
            amountUsd: run.money.amountUsd,
            ferret: member,
          },
          headers: { 'x-fy-request-id': `${crypto.randomUUID()}:detach` },
        });
        update(run.task, {
          outcome: { kind: 'allowed', words: 'The ferret keeps its work and is no longer under this limit.' },
        });
      } else {
        await taskChoice(client, run, choice, held.words, crypto.randomUUID());
        update(run.task, {
          outcome: {
            kind: choice === 'drop' ? 'done' : 'allowed',
            words:
              choice === 'drop'
                ? 'The task is dropped.'
                : 'New spec was sent. The task waits for its owner to write and approve it.',
          },
        });
      }
    } catch (failure) {
      const why = refusalWords(failure);
      const allowed = choice === 'continue' && press?.allowed;
      if (choice === 'continue' && !allowed && knownNotSent(failure)) presses.current.delete(run.task);
      update(run.task, {
        outcome: {
          kind: allowed ? 'half' : knownNotSent(failure) ? 'refused' : 'unknown',
          words: allowed
            ? `More money is allowed. ${knownNotSent(failure) ? 'The next step was refused.' : 'We do not know if the next step arrived.'} ${why}`
            : `${knownNotSent(failure) ? 'Not sent.' : 'We do not know if this arrived.'} ${why}`,
        },
      });
    } finally {
      busy.current.delete(run.task);
      update(run.task, { busy: false });
      reload();
    }
  };

  if (state.kind === 'reading')
    return (
      <p className="fy-ask-card__line" data-ask-card="money" role="status">
        Reading the money stop…
      </p>
    );
  if (state.kind === 'failed')
    return (
      <section
        className="kt-panel fy-ask-card"
        data-ask-card="money"
        data-money-state="unreadable"
        aria-label="Money stop"
      >
        <h3 className="fy-ask-card__title">This money stop could not be read</h3>
        {Object.entries(kept).map(([task, value]) => (
          <div key={task}>
            {result(value.outcome)}
            {value.words === '' ? null : (
              <p className="fy-ask-card__line">
                Your words for {task}: {value.words}
              </p>
            )}
          </div>
        ))}
        <p className="fy-ask-card__refused" role="alert">
          {state.why}
        </p>
        <Button data-money-reload="" onClick={reload} type="button" variant="secondary">
          Try again
        </Button>
      </section>
    );
  return <MoneyBody value={state.value} kept={kept} update={update} choose={choose} reload={reload} />;
}

function MoneyBody({
  value,
  kept,
  update,
  choose,
  reload,
}: {
  readonly value: MoneyRecovery;
  readonly kept: Readonly<Record<string, Kept>>;
  readonly update: (task: string, part: Partial<Kept>) => void;
  readonly choose: (
    run: MoneyRecoveryRun,
    choice: 'continue' | 'new-spec' | 'drop' | 'detach',
    member?: string,
  ) => Promise<void>;
  readonly reload: () => void;
}): ReactNode {
  return (
    <section className="kt-panel fy-ask-card fy-money-card" data-ask-card="money" aria-label="Money stop">
      <h3 className="fy-ask-card__title">The money stop</h3>
      {value.runs.length === 0 ? (
        <p className="fy-ask-card__line">This stop is answered. Nothing is waiting on you here.</p>
      ) : null}
      {value.runs.map(run => {
        const held = kept[run.task] ?? EMPTY;
        const done = run.state === 'answered' || held.outcome?.kind === 'done';
        const go = !done && run.continuation !== undefined && run.money?.allowAvailable === true;
        const half = held.outcome?.kind === 'half' || run.state === 'allowed';
        const change = !done && (run.hold !== undefined || run.canChangeTask === true);
        return (
          <section className="fy-money-card__run" data-money-run={run.task} key={`${run.task}:${run.generation}`}>
            <h4 className="fy-ask-card__title">
              {run.title} <span className="fy-money-card__ref">{run.task}</span>
            </h4>
            {!done && run.state !== 'unreadable' ? <p className="fy-ask-card__label">Why it stopped</p> : null}
            <p className="fy-ask-card__line">{done ? 'This stop is answered.' : run.sentence}</p>
            <details className="fy-money-card__folder">
              <summary>
                Work kept: <code>{run.folder.split('/').filter(Boolean).at(-1) ?? run.folder}</code>
              </summary>
              <code>{run.folder}</code>
            </details>
            {result(held.outcome)}
            {!done ? (
              <>
                <label className="fy-ask-card__label" htmlFor={`money-words-${run.task}`}>
                  Your words (optional)
                </label>
                <textarea
                  id={`money-words-${run.task}`}
                  data-money-words={run.task}
                  className="fy-ask-card__words"
                  rows={2}
                  maxLength={MAX_HOLD_WORDS}
                  value={held.words}
                  disabled={held.busy}
                  onChange={event => update(run.task, { words: event.target.value })}
                />
                {go && !half && run.money !== undefined && run.money.amountUsd > run.money.settingUsd ? (
                  <p className="fy-ask-card__line">
                    This is above the usual ${run.money.settingUsd.toFixed(2)}: confirm with your passkey. Raise the
                    usual amount in Settings and you are not asked each time.
                  </p>
                ) : null}
                {go ? <p className="fy-ask-card__line">Today’s spend still counts.</p> : null}
                <div className="fy-ask-card__actions">
                  {go ? (
                    <Button
                      className="fy-ask-card__button"
                      data-money-go={run.task}
                      busy={held.busy}
                      busyLabel="Sending…"
                      disabled={held.busy}
                      type="button"
                      onClick={() => void choose(run, 'continue')}
                    >
                      {half
                        ? run.continuation?.kind === 'hold'
                          ? 'Send More rounds'
                          : 'Start the rounds'
                        : `Go on with up to $${run.money?.amountUsd.toFixed(2)}`}
                    </Button>
                  ) : null}
                  {change && !held.confirming ? (
                    <>
                      <Button
                        className="fy-ask-card__button"
                        data-money-choice="new-spec"
                        variant="secondary"
                        disabled={held.busy}
                        type="button"
                        onClick={() => void choose(run, 'new-spec')}
                      >
                        New spec
                      </Button>
                      <Button
                        className="fy-ask-card__button"
                        data-money-choice="drop"
                        variant="destructive-quiet"
                        disabled={held.busy}
                        type="button"
                        onClick={() => void choose(run, 'drop')}
                      >
                        Drop it
                      </Button>
                    </>
                  ) : null}
                  <Button
                    className="fy-ask-card__button"
                    data-money-reload=""
                    variant="quiet"
                    type="button"
                    onClick={reload}
                    disabled={held.busy}
                  >
                    Try again
                  </Button>
                </div>
                {held.confirming ? (
                  <div className="fy-ask-card__confirm">
                    <p className="fy-ask-card__line">Drop {run.task} for good? This closes the task.</p>
                    <div className="fy-ask-card__actions">
                      <Button
                        data-money-choice="drop-confirm"
                        variant="destructive"
                        type="button"
                        disabled={held.busy}
                        onClick={() => void choose(run, 'drop')}
                      >
                        Yes, drop it
                      </Button>
                      <Button variant="quiet" type="button" onClick={() => update(run.task, { confirming: false })}>
                        Keep it
                      </Button>
                    </div>
                  </div>
                ) : null}
                {run.money === undefined || run.members.length === 0 ? null : (
                  <details data-money-members="" className="fy-money-card__members">
                    <summary>Take a ferret out</summary>
                    <p className="fy-ask-card__line">
                      It keeps its work and is no longer under this limit. Confirm with your passkey.
                    </p>
                    <ul className="fy-ask-card__list">
                      {run.members.map(member => (
                        <li key={member.id}>
                          <span>{member.name}</span>
                          <Button
                            variant="quiet"
                            type="button"
                            data-money-detach={member.id}
                            disabled={held.busy}
                            onClick={() => void choose(run, 'detach', member.id)}
                          >
                            Take out
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </>
            ) : null}
          </section>
        );
      })}
    </section>
  );
}
