/**
 * Removing a login that runtimes still use, on the Logins card (Logins' `logins.remove-in-use` slot).
 *
 * Each runtime on the login is moved to another login of the same tool or removed with it; the machine's default runtime, when
 * it goes, gets another default. Then the usual two steps: the daemon's dry run is shown in its own words, and one red button
 * removes the login. The daemon moves the runtimes and removes the login in ONE apply, and what it refuses is shown as it said it:
 * nothing here says "removed" before the daemon did.
 */
import { Loading } from '@ferretry/app/ui';
import type { LoginView } from '@ferretry/plugin-logins/contract';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { AccountChangeView, MachineView } from '../../../../contract/index.ts';
import type { RuntimesClient } from '../../../lib/client.ts';
import { loginWords } from '../../../lib/login-words.ts';
import { runtimeWords } from '../../../lib/runtime-words.ts';
import { Button, SelectBox } from '../../../ui.ts';
import { ChangeApplyPanel, useAccountChanges } from '../shell/apply-change-panel.tsx';
import { changeRefusalSentence, readMachine } from '../shell/apply-change.ts';
import { type MachineData, readMachineData } from './machine-data.ts';
import {
  allChosen,
  defaultCandidates,
  firstChoice,
  losesDefault,
  moveTargets,
  removalChange,
  type RuntimeChoice,
  runtimesOnLogin,
} from './remove-login-model.ts';

interface RemoveLoginInUseProps {
  readonly client: RuntimesClient;
  readonly loginId: string;
  /** The login in the words its card says it. */
  readonly name: string;
  readonly onRemoved: () => void;
  readonly onKeep: () => void;
}

interface Read {
  readonly data: MachineData;
  readonly machine: MachineView | null;
}

const REMOVE_IT = 'remove';
const keyOf = (choice: RuntimeChoice | undefined): string =>
  choice === undefined ? '' : choice.kind === 'remove' ? REMOVE_IT : `move:${choice.to}`;
const choiceOf = (key: string): RuntimeChoice | undefined =>
  key === '' ? undefined : key === REMOVE_IT ? { kind: 'remove' } : { kind: 'move', to: key.slice('move:'.length) };

export function RemoveLoginInUse({ client, loginId, name, onRemoved, onKeep }: RemoveLoginInUseProps) {
  const changes = useAccountChanges({ client });
  const [read, setRead] = useState<Read | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [choices, setChoices] = useState<ReadonlyMap<string, RuntimeChoice | undefined>>(new Map());
  const [newDefault, setNewDefault] = useState('');
  const [staged, setStaged] = useState<AccountChangeView | null>(null);
  // What the daemon said when the move landed and the removal did not: kept on screen after the page is read again.
  const [said, setSaid] = useState<string | null>(null);
  const seeded = useRef(new Set<string>());
  const latest = useRef(changes);
  latest.current = changes;

  const load = useCallback(async (): Promise<void> => {
    try {
      const [data, machine] = await Promise.all([readMachineData(client), readMachine(client).catch(() => null)]);
      setRead({ data, machine });
      setFailed(null);
    } catch (error) {
      setFailed(changeRefusalSentence(error));
    }
  }, [client]);
  useEffect(() => {
    void load();
  }, [load]);

  const login: LoginView | undefined = read?.data.credentials.logins.find(each => each.id === loginId);
  const runtimes = read?.data.runtimes.runtimes ?? [];
  const rows = login === undefined ? [] : runtimesOnLogin(login, runtimes);
  const logins = read?.data.credentials.logins ?? [];
  const loginNames = loginWords(runtimes, logins, true);
  const words = runtimeWords(runtimes, logins);
  const sayLogin = (each: LoginView): string => loginNames.get(each.id)?.name ?? each.id;
  const machineName = read?.data.credentials.machine ?? 'This machine';
  // The login as the Logins page says it; the slot's own name only when the list cannot say.
  const shown = loginNames.get(loginId)?.name ?? name;

  // Preselect once per runtime: the first ready login, else nothing.
  useEffect(() => {
    if (login === undefined) return;
    const next = new Map(choices);
    let changed = false;
    for (const row of rows) {
      if (seeded.current.has(row.name)) continue;
      seeded.current.add(row.name);
      next.set(row.name, firstChoice(moveTargets(row, logins, loginId, sayLogin)));
      changed = true;
    }
    if (changed) setChoices(next);
  });

  const needsDefault = losesDefault(read?.machine ?? null, choices);
  const candidates = defaultCandidates(runtimes, choices).filter(
    runtime => runtime.name !== read?.machine?.defaultRuntime,
  );
  const defaultPick = needsDefault
    ? candidates.some(c => c.name === newDefault)
      ? newDefault
      : (candidates[0]?.name ?? '')
    : '';
  const ready = allChosen(rows, choices) && (!needsDefault || defaultPick !== '');
  const selectId = useId();

  const stage = async (): Promise<void> => {
    setSaid(null);
    const result = await changes.stage(removalChange(loginId, rows, choices, needsDefault ? defaultPick : undefined));
    if (result.kind === 'staged') setStaged(result.staged);
  };
  const remove = async (): Promise<void> => {
    if (staged === null) return;
    const result = await changes.applyStaged(staged);
    // Only the daemon's own "applied" is a removal: a login it holds for the owner is still there (its runtimes may have moved).
    const held =
      result.kind === 'applied' && result.outcome.outcome === 'login-changed' && result.outcome.result === 'held';
    if (result.kind === 'applied' && !held) {
      setStaged(null);
      onRemoved();
      return;
    }
    const sentence =
      result.kind === 'applied'
        ? `Waiting for your confirmation: ${(result.outcome.outcome === 'login-changed' ? (result.outcome.sentences ?? []) : []).join('; ')}`
        : result.sentence;
    // Not removed. A move may have landed first: say the daemon's sentence and read the page again.
    setStaged(null);
    setSaid(sentence);
    await load();
  };
  const keep = (): void => {
    changes.clear();
    onKeep();
  };

  if (failed !== null && read === null)
    return (
      <div className="flex flex-col items-start gap-2" data-login-remove-in-use-failed="">
        <p role="alert" className="m-0 text-cell leading-base text-err">
          {failed}
        </p>
        <Button type="button" onClick={keep}>
          Keep it
        </Button>
      </div>
    );
  if (read === null) return <Loading compact kind="page" label="Checking which runtimes use this login…" />;

  if (staged !== null)
    return (
      <div role="alert" className="flex w-full flex-col gap-3" data-login-remove-in-use="staged">
        <p className="m-0 text-row font-semibold text-fg">{staged.summary}</p>
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-muted"
          data-login-remove-consequences=""
        >
          {staged.consequences.map(sentence => (
            <li key={sentence}>• {sentence}</li>
          ))}
        </ul>
        <ChangeApplyPanel
          machineName={machineName}
          authority={changes.authority}
          busy={changes.busy}
          busyLabel="Removing…"
          refusal={changes.refusal}
          submitLabel="Remove login"
          variant="danger"
          onSubmit={() => void remove()}
        >
          <Button type="button" disabled={changes.busy} data-login-remove-keep="" onClick={keep}>
            Keep it
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={changes.busy}
            onClick={() => {
              changes.clear();
              setStaged(null);
            }}
          >
            Change choices
          </Button>
        </ChangeApplyPanel>
      </div>
    );

  return (
    <div className="flex w-full min-w-0 flex-col gap-3" data-login-remove-in-use="choose">
      {said === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-login-remove-said="">
          {said}
        </p>
      )}
      {rows.length === 0 ? (
        <p className="m-0 text-cell leading-base text-fg" data-login-remove-none="">
          No runtime uses {shown} any more.
        </p>
      ) : (
        <>
          <p className="m-0 text-cell leading-base text-fg" data-login-remove-intro="">
            {rows.length === 1 ? '1 runtime uses' : `${String(rows.length)} runtimes use`} {name}. Choose what happens
            to {rows.length === 1 ? 'it' : 'each'} before the login goes.
          </p>
          <ul className="m-0 flex list-none flex-col gap-3 p-0" data-login-remove-runtimes="">
            {rows.map(row => {
              const targets = moveTargets(row, logins, loginId, sayLogin);
              const label = words.get(row.name)?.name ?? row.name;
              return (
                <li key={row.name} className="flex min-w-0 flex-col gap-1" data-login-remove-runtime={row.name}>
                  <label htmlFor={`${selectId}-${row.name}`} className="text-cell font-semibold text-fg">
                    {label}
                  </label>
                  <SelectBox
                    id={`${selectId}-${row.name}`}
                    label={`What happens to ${label}`}
                    value={keyOf(choices.get(row.name))}
                    disabled={changes.busy}
                    onChange={value => {
                      changes.clear();
                      setChoices(new Map(choices).set(row.name, choiceOf(value)));
                    }}
                    options={[
                      { value: '', label: 'Choose…' },
                      ...targets.map(target => ({
                        value: `move:${target.id}`,
                        label: `Move to ${target.name}${target.needsSignIn ? ' (needs sign-in)' : ''}`,
                      })),
                      { value: REMOVE_IT, label: 'Remove it too' },
                    ]}
                  />
                  {targets.length === 0 ? (
                    <span className="text-meta leading-base text-muted" data-login-remove-no-target="">
                      No other login drives {row.harnessDisplayName ?? row.harness}.
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {needsDefault ? (
        <div className="flex flex-col gap-1" data-login-remove-default="">
          <label htmlFor={`${selectId}-default`} className="text-cell font-semibold text-fg">
            New default runtime
          </label>
          <p className="m-0 text-meta leading-base text-muted">
            {machineName}’s default runtime goes with this login, so new agents need another one.
          </p>
          <SelectBox
            id={`${selectId}-default`}
            label="New default runtime"
            value={defaultPick}
            disabled={changes.busy}
            onChange={setNewDefault}
            options={candidates.map(runtime => ({
              value: runtime.name,
              label: words.get(runtime.name)?.name ?? runtime.name,
            }))}
          />
          {candidates.length === 0 ? (
            <span className="text-meta leading-base text-err" data-login-remove-no-default="">
              No other runtime is left to be the default. Add one first.
            </span>
          ) : null}
        </div>
      ) : null}
      {changes.refusal === null ? null : (
        <p role="alert" className="m-0 text-cell leading-base text-err" data-change-refusal="">
          {changes.refusal}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="primary"
          disabled={!ready || changes.busy}
          data-login-remove-check=""
          onClick={() => void stage()}
        >
          {changes.busy ? 'Checking…' : 'Check what this does'}
        </Button>
        <Button type="button" data-login-remove-keep="" onClick={keep}>
          Keep it
        </Button>
      </div>
    </div>
  );
}
