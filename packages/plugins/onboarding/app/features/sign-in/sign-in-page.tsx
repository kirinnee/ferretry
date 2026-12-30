/**
 * "SIGN IN TO YOUR AI TOOLS" (the second page of setup): one ChoiceList row per ticked tool that has no login that works, drawn
 * only then. A row says Ready, or offers **Sign in** (that tool's OWN flow, inline: Logins' panel for it, the same routes and
 * the same passkey step-up as Settings) or **Use an API key**. A login whose credential comes from a token file or the
 * environment says where it comes from and offers no Sign in. The page draws no title, progress or footer: the flow owns them,
 * and the one primary is the footer's (Next, or the flow's own "Sign in to …" while one is idle).
 *
 * It decides itself on mount, the way every conditional page does: nothing to ask (no ticked tool, or each already works) is
 * `notNeeded()` before anything is drawn. A page that was shown stays: signing in flips its rows to Ready, it never hides itself.
 * Next is REFUSED only while NO ticked tool has a login that works (one ready tool lights it, the others can be signed in later in Settings);
 * Later is the shell's and never runs the save.
 */
import type { StepHost } from '@ferretry/kernel/contract';
import { Button, ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { ActionButton } from '@ferretry/app/ui';
import { LOGIN_ACTION_LABEL, type LoginList } from '@ferretry/plugin-logins/contract';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import type { HarnessView } from '../../../contract/index.ts';
import type { BuiltinRuntimesAnswer } from './builtin-runtimes.ts';
import { FOUND_TOOL, type FoundSetup, foundLine, foundTitle } from '../found-setup/found-setup.ts';
import { MachineSignIn, programOf } from './machine-sign-in.tsx';
import {
  type SignInRow,
  type Way,
  holdWords,
  missingLine,
  nextIsDark,
  needsLogin,
  nothingToAsk,
  offersKey,
  offersSignIn,
  rowsOf,
  BUILTIN_ROW,
} from './sign-in-model.ts';

/** How long the page waits for the command a machine tool answered before it shows the plain steps. */
const COMMAND_WAIT_MS = 4000;

type Read =
  | { readonly kind: 'reading' }
  | { readonly kind: 'failed'; readonly words: string }
  | { readonly kind: 'ready'; readonly tools: readonly HarnessView[]; readonly list: LoginList };

/** What a row opens: that tool's own flow, or its keys. The page mounts what it is handed and holds no credential. */
export type FlowOf = (
  row: SignInRow,
  way: Way,
  /** Reads the tools and logins again, quietly: the row's tool was installed (or found here), so the row moves on. */
  refresh: () => void,
  /** One more quiet button for the row under the field of an open sign-in ("Use a key instead"). */
  extra?: ReactNode,
  /** Opens the row's keys: for a tool whose own panel draws "Use a key instead" itself, for it has a setting to put back first. */
  useKey?: () => void,
) => ReactNode;

const STATUS = {
  ready: 'ready',
  checking: undefined,
  missing: 'not-installed',
  'needs-sign-in': 'needs-sign-in',
  machine: 'needs-sign-in',
  fixed: 'needs-sign-in',
} as const;

/** The row's pill words: the pill says where the row stands, the button says what to do. */
const PILL: Readonly<Record<string, string | undefined>> = {
  missing: 'Not installed',
  'needs-sign-in': 'Sign in',
  machine: 'Sign in',
  fixed: 'Needs an account',
};

/** A row that takes keys only has no sign-in to press, so its pill never says "Sign in". */
const pillOf = (row: SignInRow): string | undefined =>
  row.keysOnly === true && row.state.kind === 'needs-sign-in' ? 'Needs an account' : PILL[row.state.kind];

/** The open row of a Claude Code that already runs somewhere: that, with one press, before any sign-in. */
function FoundHere({
  found,
  onUse,
  onKey,
  onSignIn,
}: {
  readonly found: FoundSetup;
  readonly onUse: () => Promise<void>;
  readonly onKey: () => void;
  readonly onSignIn: () => void;
}): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-2" data-sign-in-found={found.preset ?? 'gateway'}>
      <p className="m-0 font-semibold">{foundTitle(found)}</p>
      <p className="m-0 text-cell text-muted">{foundLine(found)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {found.lacksKey === undefined ? (
          <ActionButton onAction={onUse} busyLabel="Taking it over…" data-sign-in-way="found">
            Use it
          </ActionButton>
        ) : (
          <Button type="button" onClick={onKey} data-sign-in-way="key">
            Enter the key
          </Button>
        )}
        <Button type="button" variant="quiet" onClick={onSignIn} data-sign-in-way="sign-in">
          Sign in instead
        </Button>
      </div>
    </div>
  );
}

export function SignInPage({
  step,
  readTools,
  readLogins,
  subscribe,
  flowOf,
  commandOf,
  makeRuntimes,
  makeOwnRuntime,
  readFound,
  takeFound,
}: {
  /** Where the person's own Claude Code already runs (`found-setup.ts`); its row then offers that first. Absent, or unread: it never does. */
  readonly readFound?: () => Promise<FoundSetup | undefined>;
  /** Takes it over. Rejects with the machine's own sentence. */
  readonly takeFound?: (found: FoundSetup) => Promise<unknown>;
  readonly step: StepHost | undefined;
  /** The registry's tools with their labels and install facts (`GET /v1/onboarding` `harnesses`). */
  readonly readTools: () => Promise<readonly HarnessView[]>;
  /** The machine's logins (`GET /v1/logins`), read quietly: a page, not a person, asked. */
  readonly readLogins: () => Promise<LoginList>;
  /** Told whenever a login changes (signed in, added, switched); returns how to stop listening. */
  readonly subscribe: (onChange: () => void) => () => void;
  readonly flowOf: FlowOf;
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
  /**
   * Makes the runtime of a tool that was signed in through its own plugin's card (Kiro), if it has none. That card does it too, but a phone
   * may have thrown it away while its owner was on the tool's page. Rejects with the machine's own sentence. Absent: nothing is made.
   */
  readonly makeOwnRuntime?: (tool: { readonly key: string; readonly label: string }) => Promise<unknown>;
}): ReactNode {
  const [read, setRead] = useState<Read>({ kind: 'reading' });
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  /**
   * THE ONE TRUTH FOR THE WAY: for each row, the way that was opened (by the page as the row came to need a login, or by the person). It never
   * follows the selection on to the next row (Claude done must not start Codex), it is kept for each tool (a key chosen for Claude is still
   * there after a look at Codex) and it stays while a login is "checking", so a flow under way is never unmounted.
   */
  const [opened, setOpened] = useState<Readonly<Record<string, Way>>>({});
  const openWay = (key: string, way: Way): void => setOpened(previous => ({ ...previous, [key]: way }));
  const host = useRef(step);
  host.current = step;
  const decided = useRef(false);
  /** Said `notNeeded` on mount: the run passes over the page, so it draws nothing for the moment it is still mounted. */
  const [passed, setPassed] = useState(false);
  const [found, setFound] = useState<FoundSetup | undefined>(undefined);
  /** The machine answered that question: only then "nothing found" is known. */
  const [looked, setLooked] = useState(false);
  /** Said `ready`: the page is one a person sees, so its Next may be asked to do something. */
  const [shown, setShown] = useState(false);
  const memory = step?.segment ?? {};
  /** The command each machine sign-in tool answered when its Sign in was pressed; `null` means it could not say. */
  const [commands, setCommands] = useState<Readonly<Record<string, string | null>>>({});
  const press = (row: SignInRow): void => {
    openWay(row.key, 'sign-in');
    if (row.state.kind !== 'machine') return;
    // A command answer that never comes ends the wait: after a few seconds the box shows the plain steps (short name, Check again).
    const giveUp = setTimeout(
      () => setCommands(previous => (previous[row.key] === undefined ? { ...previous, [row.key]: null } : previous)),
      COMMAND_WAIT_MS,
    );
    (commandOf?.(row.key) ?? Promise.resolve(undefined)).then(
      command => {
        clearTimeout(giveUp);
        setCommands(previous => ({ ...previous, [row.key]: command ?? null }));
      },
      () => {
        clearTimeout(giveUp);
        setCommands(previous => ({ ...previous, [row.key]: null }));
      },
    );
  };

  const rows = read.kind === 'ready' ? rowsOf(read.tools, memory, read.list) : [];

  const load = useCallback((): void => {
    setRead({ kind: 'reading' });
    // Read WITH the logins: the row must know it before it prepares a sign-in nobody needs.
    const looking =
      readFound?.().then(
        setup => {
          setLooked(true);
          return setup;
        },
        () => undefined,
      ) ?? Promise.resolve(undefined);
    Promise.all([readTools(), readLogins(), looking]).then(
      ([tools, list, setup]) => {
        setFound(setup);
        setRead({ kind: 'ready', tools, list });
      },
      (cause: unknown) =>
        setRead({ kind: 'failed', words: cause instanceof Error ? cause.message : 'This machine did not answer.' }),
    );
  }, [readTools, readLogins, readFound]);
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

  /**
   * A missing row's card says the tool is here, but the page's own fact (the daemon's view of the tools) can lag a moment: ask again a few
   * times, with a short wait, for as long as a row still says "Not installed", so the row never stays behind the card.
   */
  const rowsNow = useRef(rows);
  rowsNow.current = rows;
  const laterChecks = useRef<ReturnType<typeof setTimeout>[]>([]);
  const checkUntilKnown = useCallback((): void => {
    check();
    for (const timer of laterChecks.current.splice(0)) clearTimeout(timer);
    for (const wait of [1000, 3000, 8000])
      laterChecks.current.push(
        setTimeout(() => {
          if (rowsNow.current.some(row => row.state.kind === 'missing')) check();
        }, wait),
      );
  }, [check]);
  useEffect(
    () => () => {
      for (const timer of laterChecks.current.splice(0)) clearTimeout(timer);
    },
    [],
  );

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

  /** The ticked tools their own plugin signed in: Next makes the runtime of each that has none. */
  const own = rows.filter(row => row.ownSignIn === true && row.state.kind === 'ready' && row.loginId === undefined);
  const ownReady = own.map(row => row.key).join();
  const makeOwn = useRef<(() => Promise<void>) | undefined>(undefined);
  makeOwn.current =
    makeOwnRuntime === undefined
      ? undefined
      : async () => {
          for (const { key, label } of own) await makeOwnRuntime({ key, label });
        };

  // Decided once, on mount, before anything is drawn: nothing to ask passes the page over; anything else shows it.
  useEffect(() => {
    if (decided.current || read.kind === 'reading') return;
    decided.current = true;
    const show = (): void => {
      setShown(true);
      host.current?.ready();
    };
    if (read.kind === 'ready' && nothingToAsk(rows)) {
      const pass = (): void => {
        setPassed(true);
        host.current?.notNeeded();
      };
      if (ownReady === '' || makeOwn.current === undefined) return pass();
      // Refused: the page is shown after all, and its Next asks again and says why.
      makeOwn.current().then(pass, show);
    } else show();
  }, [read, rows, ownReady]);

  // Next is the answer: refused only while NO ticked tool has a login that works; one ready tool is enough (Later never asks).
  const blocked = read.kind === 'ready' && nextIsDark(rows);
  const words = holdWords(rows);
  /** The key login that made the built-in row Ready: Next then makes its runtime(s). Later never has one, so it makes nothing. */
  const builtinLogin = rows.find(row => row.key === BUILTIN_ROW && row.state.kind === 'ready')?.loginId;
  const holding = useRef(false);
  useEffect(() => {
    const makesBuiltin = builtinLogin !== undefined && makeRuntimes !== undefined;
    const making = !blocked && !passed && (makesBuiltin || (shown && ownReady !== '' && makeOwnRuntime !== undefined));
    if (!blocked && !making && !holding.current) return;
    holding.current = blocked || making;
    host.current?.commit(
      blocked
        ? async () => {
            throw new Error(words);
          }
        : making
          ? async () => {
              await makeOwn.current?.();
              const answer = makesBuiltin ? await makeRuntimes(builtinLogin) : undefined;
              if (answer?.kind === 'refused') throw new Error(answer.sentence);
            }
          : null,
    );
  }, [blocked, passed, shown, words, builtinLogin, makeRuntimes, ownReady, makeOwnRuntime]);

  // The footer is only Next, and it is DARK until one ticked tool has a login that works; the line near it says what is missing, or what can wait.
  // A sign-in below draws its own buttons in its own lines; none of them is handed to the footer.
  useEffect(() => {
    host.current?.act?.(blocked ? { label: 'Next', disabled: true, onClick: () => undefined } : null);
  }, [blocked]);
  useEffect(() => () => host.current?.act?.(null), []);

  const current = chosen ?? rows.find(needsLogin)?.key ?? null;
  const currentRow = rows.find(row => row.key === current);
  // THE OPEN ROW IS PREPARED: the sign-in of the row that is open starts as it opens (the daemon's own flow, inside Logins' panel), once
  // for each tool in a visit; a person never presses "Sign in" in the setup. A row that takes keys only shows its keys.
  // A row counts as prepared only when something was really started: its way is opened (and a machine tool's command asked) the moment it has one
  // (as it opens, or when it goes from "missing" to a tool with a way), and never again while that way stands.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `press` only reads what this effect already holds; `opened` makes it once per tool.
  useEffect(() => {
    if (currentRow === undefined || !needsLogin(currentRow)) return;
    if (currentRow.state.kind === 'checking' || currentRow.state.kind === 'missing') return;
    if (opened[currentRow.key] !== undefined) return;
    // What the tool already runs on stands there first; a sign-in starts only when the person asks for one.
    if (found !== undefined && currentRow.key === FOUND_TOOL) return;
    if (offersSignIn(currentRow)) press(currentRow);
    else if (offersKey(currentRow)) openWay(currentRow.key, 'key');
  }, [currentRow, opened, found]);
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

  const way: Way | undefined = current === null ? undefined : opened[current];
  const optionOf = (row: SignInRow): ChoiceListOption => {
    const { state } = row;
    // The detail stays while the row needs a login, so a flow that is under way (its login "checking" for a moment) is never unmounted.
    const open = current === row.key && needsLogin(row);
    const idle = state.kind !== 'checking';
    // The row of quiet ways is drawn only when it holds a button, so an empty one never costs a gap.
    const waysShown =
      idle && ((offersSignIn(row) && way === 'key') || (offersKey(row) && !offersSignIn(row) && way !== 'key'));
    // THE OPEN ROW SAYS ONLY ITS NAME (its lines say the rest); another row is one low line: its name, and Ready with the account or nothing.
    const showsState = (!open && state.kind === 'ready') || state.kind === 'checking' || state.kind === 'fixed';
    return {
      id: row.key,
      title: row.label,
      ...(showsState ? { value: state.kind === 'checking' ? 'Checking this sign-in…' : state.words } : {}),
      ...(!showsState || STATUS[state.kind] === undefined
        ? {}
        : {
            status: STATUS[state.kind],
            ...(pillOf(row) === undefined ? {} : { statusLabel: pillOf(row) }),
          }),
      ...(open
        ? {
            detail: (
              <div className="flex min-w-0 flex-col gap-2 px-4 -mb-1" data-sign-in-detail={row.key}>
                {row.refusal === undefined ? null : (
                  <p className="m-0 text-cell text-muted" data-sign-in-refusal="">
                    {row.refusal}
                  </p>
                )}
                {found !== undefined && row.key === FOUND_TOOL && state.kind !== 'missing' && way === undefined ? (
                  <FoundHere
                    found={found}
                    onUse={async () => {
                      await takeFound?.(found);
                      check();
                    }}
                    onKey={() => openWay(row.key, 'key')}
                    onSignIn={() => press(row)}
                  />
                ) : state.kind === 'missing' ? (
                  flowOf(row, 'sign-in', checkUntilKnown)
                ) : way === undefined ? null : state.kind === 'machine' ? (
                  commands[row.key] === undefined ? (
                    <p className="m-0 text-cell text-muted" data-sign-in-reading="">
                      Looking up how to sign in to {row.label}…
                    </p>
                  ) : (
                    <MachineSignIn
                      label={row.label}
                      program={programOf(row.key)}
                      command={commands[row.key] ?? undefined}
                      onCheck={check}
                      driven={flowOf(row, way, check) ?? undefined}
                    />
                  )
                ) : (
                  flowOf(
                    row,
                    way,
                    check,
                    // Under the field, in the one quiet row beside Start over: the way to a key instead.
                    idle && offersKey(row) && offersSignIn(row) && way === 'sign-in' ? (
                      <Button
                        type="button"
                        variant="quiet"
                        onClick={() => openWay(row.key, 'key')}
                        data-sign-in-way="key"
                      >
                        Use a key instead
                      </Button>
                    ) : undefined,
                    () => openWay(row.key, 'key'),
                  )
                )}
                {/* What stands only in a person's shell is read by nobody: they enter it. */}
                {row.key === FOUND_TOOL && looked && found === undefined && way === 'sign-in' && offersKey(row) ? (
                  <p className="m-0 text-cell text-muted" data-sign-in-shell="">
                    Do you use Bedrock from your shell?{' '}
                    <button type="button" className="fy-inline-action" onClick={() => openWay(row.key, 'key')}>
                      Enter it here
                    </button>
                  </p>
                ) : null}
                {/* A tool that takes keys only (or the person chose a key) has no sign-in lines: the way to one is a quiet button. */}
                {waysShown && (way !== undefined || found === undefined || row.key !== FOUND_TOOL) ? (
                  <div className="flex flex-wrap items-center gap-2" data-sign-in-ways={row.key}>
                    {offersSignIn(row) && way === 'key' ? (
                      <Button variant="quiet" onClick={() => press(row)} data-sign-in-way="sign-in">
                        Sign in instead
                      </Button>
                    ) : null}
                    {!offersSignIn(row) && way !== 'key' ? (
                      <Button variant="quiet" onClick={() => openWay(row.key, 'key')} data-sign-in-way="key">
                        {LOGIN_ACTION_LABEL['add-key']}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ),
          }
        : {}),
    };
  };

  // The open row and three others stand in the list; any more are behind one closed line "N more".
  const SHOWN_OTHERS = 3;
  const others = rows.filter(row => row.key !== current);
  const hidden = others.length > SHOWN_OTHERS ? others.slice(SHOWN_OTHERS) : [];
  const listed = rows.filter(row => !hidden.includes(row));
  const hiddenHoldsCurrent = hidden.some(row => row.key === current);

  return (
    <div className="flex min-w-0 flex-col gap-3" data-onboarding-step-body="sign-in" data-ready-check="">
      <ChoiceList
        mode="one"
        label="Sign in to your AI tools"
        groups={[{ id: 'tools', label: 'AI tools', options: listed.map(optionOf) }]}
        value={current}
        onChange={setChosen}
      />
      {hidden.length === 0 ? null : (
        <details open={hiddenHoldsCurrent} data-sign-in-more="">
          <summary className="cursor-pointer text-cell text-muted">{hidden.length} more</summary>
          <ChoiceList
            mode="one"
            label="More AI tools"
            groups={[{ id: 'more', label: 'More AI tools', options: hidden.map(optionOf) }]}
            value={current}
            onChange={setChosen}
          />
        </details>
      )}
      {blocked ? (
        <p className="sr-only" data-sign-in-missing="">
          {missingLine(rows)}
        </p>
      ) : missingLine(rows) === '' ? null : (
        <p className="m-0 text-cell leading-base text-muted" data-sign-in-later="">
          {missingLine(rows)}
        </p>
      )}
    </div>
  );
}
