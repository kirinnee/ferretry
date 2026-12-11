/**
 * "SIGN IN TO YOUR AI TOOLS" (the second page of setup): one ChoiceList row per ticked tool that has no login that works, drawn
 * only then. A row says Ready, or offers **Sign in** (that tool's OWN flow, inline: Logins' panel for it, the same routes and
 * the same passkey step-up as Settings) or **Use an API key**. A login whose credential comes from a token file or the
 * environment says where it comes from and offers no Sign in. The page draws no title, progress or footer: the flow owns them,
 * and the one primary is the footer's (Next, or the flow's own "Sign in to …" while one is idle).
 *
 * It decides itself on mount, the way every conditional page does: nothing to ask (no ticked tool, or each already works) is
 * `notNeeded()` before anything is drawn. A page that was shown stays: signing in flips its rows to Ready, it never hides itself.
 * Next is REFUSED while a ticked tool has no login that works; Later is the shell's and never runs the save.
 *
 * Under the rows each login that exists gets one compact **Personal / Work** choice (`PoolChoice`): nothing chosen until pressed,
 * a press writes that login's `pool`, and it never holds, answers or refuses the page.
 */
import type { StepAct, StepHost } from '@ferretry/kernel/contract';
import { Button, ChoiceList, type ChoiceListOption } from '@ferretry/app';
import type { LoginList } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { HarnessView } from '../../../contract/index.ts';
import { BUILTIN_ROW } from '../agents/agents-model.ts';
import type { BuiltinRuntimesAnswer } from './builtin-runtimes.ts';
import { PoolChoice } from './pool-choice.tsx';
import type { PoolFiles } from './pool-files.ts';
import { MachineSignIn, programOf } from './machine-sign-in.tsx';
import {
  type SignInRow,
  type Way,
  blocksNext,
  holdWords,
  needsLogin,
  nothingToAsk,
  offersKey,
  offersSignIn,
  rowsOf,
} from './sign-in-model.ts';

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly words: string }
  | { readonly kind: 'ready'; readonly tools: readonly HarnessView[]; readonly list: LoginList };

/** What a row opens: that tool's own flow, or its keys. The page mounts what it is handed and holds no credential. */
export type FlowOf = (row: SignInRow, way: Way, onAct: (spec: StepAct | null) => void) => ReactNode;

const STATUS = {
  ready: 'ready',
  checking: undefined,
  'needs-sign-in': 'needs-sign-in',
  machine: 'needs-sign-in',
  fixed: 'needs-sign-in',
} as const;

/** The row's pill words: the pill says where the row stands, the button says what to do. */
const PILL: Readonly<Record<string, string | undefined>> = {
  'needs-sign-in': 'Sign in',
  machine: 'Sign in',
  fixed: 'Needs a login',
};

/** A row that takes keys only has no sign-in to press, so its pill never says "Sign in". */
const pillOf = (row: SignInRow): string | undefined =>
  row.keysOnly === true && row.state.kind === 'needs-sign-in' ? 'Needs a login' : PILL[row.state.kind];

export function SignInPage({
  step,
  readTools,
  readLogins,
  subscribe,
  flowOf,
  pools,
  commandOf,
  makeRuntimes,
}: {
  readonly step: StepHost | undefined;
  /** The registry's tools with their labels and install facts (`GET /v1/onboarding` `harnesses`). */
  readonly readTools: () => Promise<readonly HarnessView[]>;
  /** The machine's logins (`GET /v1/logins`), read quietly: a page, not a person, asked. */
  readonly readLogins: () => Promise<LoginList>;
  /** Told whenever a login changes (signed in, added, switched); returns how to stop listening. */
  readonly subscribe: (onChange: () => void) => () => void;
  readonly flowOf: FlowOf;
  /** The logins' files, for the Personal / Work choice. */
  readonly pools: PoolFiles;
  /**
   * The absolute command this machine resolves for a tool whose own CLI holds its sign-in, read only when the person presses Sign in
   * (`undefined`: it could not say, and the page says to run the tool's own command). Absent: the same.
   */
  readonly commandOf?: (key: string) => Promise<string | undefined>;
  /**
   * Makes the built-in agent's runtime(s) for the key login that made its row Ready (`ensureBuiltinRuntimes`). Run by Next, the person's act, so a
   * passkey step-up can be asked; an answer that refuses stops Next and says why. Absent: nothing is made.
   */
  readonly makeRuntimes?: (loginId: string) => Promise<BuiltinRuntimesAnswer>;
}): ReactNode {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  /** The way the person opened, and for WHICH row: it never follows the selection on to the next row (Claude done must not start Codex). */
  const [opened, setOpened] = useState<{ readonly key: string; readonly way: Way } | undefined>(undefined);
  const host = useRef(step);
  host.current = step;
  const decided = useRef(false);
  /** Said `notNeeded` on mount: the run passes over the page, so it draws nothing for the moment it is still mounted. */
  const [passed, setPassed] = useState(false);
  const memory = step?.segment ?? {};
  /** The command each machine sign-in tool answered when its Sign in was pressed; `null` means it could not say. */
  const [commands, setCommands] = useState<Readonly<Record<string, string | null>>>({});
  const press = (row: SignInRow): void => {
    setOpened({ key: row.key, way: 'sign-in' });
    if (row.state.kind !== 'machine') return;
    (commandOf?.(row.key) ?? Promise.resolve(undefined)).then(
      command => setCommands(previous => ({ ...previous, [row.key]: command ?? null })),
      () => setCommands(previous => ({ ...previous, [row.key]: null })),
    );
  };

  const rows = read.kind === 'ready' ? rowsOf(read.tools, memory, read.list) : [];

  const load = useCallback((): void => {
    setRead({ kind: 'reading' });
    Promise.all([readTools(), readLogins()]).then(
      ([tools, list]) => setRead({ kind: 'ready', tools, list }),
      (cause: unknown) =>
        setRead({ kind: 'failed', words: cause instanceof Error ? cause.message : 'This machine did not answer.' }),
    );
  }, [readTools, readLogins]);
  useEffect(() => {
    load();
  }, [load]);
  /** Check again: reads the tools and logins once more WITHOUT blanking the page, and keeps what is shown when the read fails. */
  const check = useCallback((): void => {
    Promise.all([readTools(), readLogins()]).then(
      ([tools, list]) => setRead({ kind: 'ready', tools, list }),
      () => undefined,
    );
  }, [readTools, readLogins]);

  // A login that changed is read again; the rows follow it. A first read that failed is not retried by an event.
  useEffect(
    () =>
      subscribe(() => {
        readLogins().then(
          list => setRead(previous => (previous.kind === 'ready' ? { ...previous, list } : previous)),
          () => undefined,
        );
      }),
    [subscribe, readLogins],
  );

  // Decided once, on mount, before anything is drawn: nothing to ask passes the page over; anything else shows it.
  useEffect(() => {
    if (decided.current || read.kind === 'reading') return;
    decided.current = true;
    if (read.kind === 'ready' && nothingToAsk(rows)) {
      setPassed(true);
      host.current?.notNeeded();
    } else host.current?.ready();
  }, [read, rows]);

  // Next is the answer: refused while a ticked tool has no login that works (Later never asks).
  const blocked = read.kind === 'ready' && rows.some(blocksNext);
  const words = holdWords(rows);
  /** The key login that made the built-in row Ready: Next then makes its runtime(s). Later never has one, so it makes nothing. */
  const builtinLogin = rows.find(row => row.key === BUILTIN_ROW && row.state.kind === 'ready')?.loginId;
  const holding = useRef(false);
  useEffect(() => {
    const making = !blocked && !passed && builtinLogin !== undefined && makeRuntimes !== undefined;
    if (!blocked && !making && !holding.current) return;
    holding.current = blocked || making;
    host.current?.commit(
      blocked
        ? async () => {
            throw new Error(words);
          }
        : making
          ? async () => {
              const answer = await makeRuntimes(builtinLogin);
              if (answer.kind === 'refused') throw new Error(answer.sentence);
            }
          : null,
    );
  }, [blocked, passed, words, builtinLogin, makeRuntimes]);

  const onAct = useCallback((spec: StepAct | null) => host.current?.act?.(spec), []);

  if (read.kind === 'reading' || passed) return null;
  if (read.kind === 'failed')
    return (
      <p className="m-0 text-cell text-warn" role="alert" data-sign-in-failed="">
        Could not read the logins on this machine: {read.words}{' '}
        <button type="button" className="fy-inline-action" onClick={load}>
          Try again
        </button>
      </p>
    );

  const marked = rows.flatMap(row => (row.loginId === undefined ? [] : [{ ...row, loginId: row.loginId }]));
  const current = chosen ?? rows.find(needsLogin)?.key ?? null;
  const way = opened?.key === current ? opened?.way : undefined;
  const optionOf = (row: SignInRow): ChoiceListOption => {
    const { state } = row;
    // The detail stays while the row needs a login, so a flow that is under way (its login "checking" for a moment) is never unmounted.
    const open = current === row.key && needsLogin(row);
    const idle = state.kind !== 'checking';
    return {
      id: row.key,
      title: row.label,
      value: state.kind === 'checking' ? 'Checking this sign-in…' : state.words,
      ...(STATUS[state.kind] === undefined
        ? {}
        : {
            status: STATUS[state.kind],
            ...(pillOf(row) === undefined ? {} : { statusLabel: pillOf(row) }),
          }),
      ...(open
        ? {
            detail: (
              <div className="flex min-w-0 flex-col gap-3 px-4 pb-3" data-sign-in-detail={row.key}>
                {row.refusal === undefined ? null : (
                  <p className="m-0 text-cell text-muted" data-sign-in-refusal="">
                    {row.refusal}
                  </p>
                )}
                {way === undefined ? null : state.kind === 'machine' ? (
                  commands[row.key] === undefined ? null : (
                    <MachineSignIn
                      label={row.label}
                      program={programOf(row.key)}
                      command={commands[row.key] ?? undefined}
                      onCheck={check}
                      driven={flowOf(row, way, onAct) ?? undefined}
                    />
                  )
                ) : (
                  flowOf(row, way, onAct)
                )}
                <div className="flex flex-wrap items-center gap-2" data-sign-in-ways={row.key}>
                  {idle && offersSignIn(row) && way !== 'sign-in' ? (
                    <Button variant="secondary" onClick={() => press(row)} data-sign-in-way="sign-in">
                      Sign in
                    </Button>
                  ) : null}
                  {idle && offersKey(row) && way !== 'key' ? (
                    <Button
                      variant="quiet"
                      onClick={() => setOpened({ key: row.key, way: 'key' })}
                      data-sign-in-way="key"
                    >
                      Use an API key
                    </Button>
                  ) : null}
                </div>
              </div>
            ),
          }
        : {}),
    };
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-onboarding-step-body="sign-in">
      <ChoiceList
        mode="one"
        label="Sign in to your AI tools"
        groups={[{ id: 'tools', label: 'AI tools', options: rows.map(optionOf) }]}
        value={current}
        onChange={setChosen}
      />
      {marked.length === 0 ? null : (
        <section
          aria-label="Personal or work"
          className="flex min-w-0 flex-col gap-3 rounded-panel border border-border p-3"
          data-sign-in-pools=""
        >
          <p className="m-0 text-cell text-muted">Is each sign-in personal or for work? You can skip this.</p>
          {marked.map(row => (
            <PoolChoice
              key={row.loginId}
              loginId={row.loginId}
              name={row.who === undefined ? row.label : `${row.label} · ${row.who}`}
              pools={pools}
            />
          ))}
        </section>
      )}
    </div>
  );
}
