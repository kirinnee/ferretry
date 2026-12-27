/**
 * "YOUR MCP SERVERS": one page, two stages. PICK lists what this machine declares and nothing is ticked: ticking a row
 * shows the whole command or address and where it goes (every ferret, or picked profiles), and the footer's one act adds
 * the ticked ones. CHECK lists what is added and what each runs: sign in where a server asks for it, then the footer's
 * act tests the untested ones, which is the yes to starting them. A server that needs a sign-in is not tested until the
 * sign-in is finished; a tested one can be tried again from its row.
 * With nothing to pick and nothing added the page skips itself. The shell owns the frame (title, progress, Back, *Skip for now*);
 * the page has no skip of its own: *Skip for now* leaves the step without adding anything and records it as left for later (a quiet
 * "Skip" of its own recorded it done, and the end page then ticked a step nobody did).
 */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { Button, SegmentedChoice, SignInLine, useButtonSettle } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { WaitLine } from '../setup-flow/wait-line.tsx';
import {
  addPicked,
  finishSignIn,
  type McpAddResult,
  type McpCall,
  type McpPageData,
  type McpPicked,
  type McpServerState,
  readPage,
  readServers,
  startSignIn,
  testServer,
} from './mcp-model.ts';
import './mcp-page.css';

/** What the person chose for one ticked row. */
interface Where {
  readonly layer: 'every' | 'some';
  readonly profiles: readonly string[];
}

const EVERY: Where = { layer: 'every', profiles: [] };

type Stage =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly words: string }
  | { readonly kind: 'pick'; readonly data: McpPageData }
  | { readonly kind: 'check'; readonly data: McpPageData; readonly servers: readonly McpServerState[] };

const sentenceOf = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message.trim() : '';
  return said === '' ? 'This machine did not answer.' : said;
};

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** The footer's act tests these: not tested yet, and not waiting for a sign-in. */
const awaitsTest = (server: McpServerState): boolean => server.test === undefined && server.signIn !== 'needed';

/** How one added server stands. A result is said by its mark and its words, never by colour alone. */
function ServerState({
  server,
  busy,
  onAgain,
}: {
  readonly server: McpServerState;
  readonly busy: boolean;
  readonly onAgain: () => void;
}): ReactNode {
  if (server.signIn === 'needed') return <p className="fy-mcp-quiet">Needs a sign-in.</p>;
  const { test } = server;
  if (test === undefined)
    return (
      <p className="fy-mcp-quiet">{server.signIn === 'done' ? 'Signed in. Not tested yet.' : 'Not tested yet.'}</p>
    );
  const Mark = test.ok ? CircleCheck : CircleAlert;
  return (
    <>
      <p className={test.ok ? 'fy-mcp-result fy-mcp-ok' : 'fy-mcp-result fy-mcp-problem'} role="status">
        <Mark size={16} aria-hidden="true" />
        <span>{test.words}</span>
      </p>
      <div>
        <Button size="sm" variant="quiet" disabled={busy} onClick={onAgain} data-mcp-again={server.name}>
          Test again
        </Button>
      </div>
    </>
  );
}

function WherePicker({
  name,
  profiles,
  where,
  onChange,
}: {
  readonly name: string;
  readonly profiles: readonly string[];
  readonly where: Where;
  readonly onChange: (next: Where) => void;
}): ReactNode {
  if (profiles.length === 0)
    return <p className="fy-mcp-quiet">Every ferret gets it. There is no profile here to limit it to.</p>;
  return (
    <>
      <SegmentedChoice
        label={`Who gets ${name}`}
        layout="fit"
        value={where.layer}
        options={[
          { value: 'every', label: 'Every ferret' },
          { value: 'some', label: 'Some profiles' },
        ]}
        onChange={layer => onChange({ ...where, layer })}
      />
      {where.layer === 'some' ? (
        <div className="fy-mcp-profiles">
          {profiles.map(profile => (
            <label key={profile} className="fy-mcp-profile">
              <input
                type="checkbox"
                checked={where.profiles.includes(profile)}
                onChange={event =>
                  onChange({
                    ...where,
                    profiles: event.target.checked
                      ? [...where.profiles, profile]
                      : where.profiles.filter(other => other !== profile),
                  })
                }
              />
              {profile}
            </label>
          ))}
        </div>
      ) : null}
    </>
  );
}

function SignIn({
  call,
  name,
  onDone,
}: {
  readonly call: McpCall;
  readonly name: string;
  readonly onDone: () => void;
}): ReactNode {
  const [flow, setFlow] = useState<{ url: string; flowId: string }>();
  const [opened, setOpened] = useState(false);
  const [pasted, setPasted] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setProblem('');
    try {
      await work();
    } catch (cause) {
      setProblem(sentenceOf(cause));
    } finally {
      setBusy(false);
    }
  };
  const start = () => run(async () => setFlow(await startSignIn(call, name)));
  const finish = (event: FormEvent): void => {
    event.preventDefault();
    if (flow === undefined || pasted.trim() === '') return;
    void run(async () => {
      await finishSignIn(call, flow.flowId, pasted.trim());
      onDone();
    });
  };
  return (
    <div className="fy-mcp-signin">
      {flow === undefined ? (
        <Button size="sm" busy={busy} onClick={() => void start()} data-mcp-signin={name}>
          Sign in to {name}
        </Button>
      ) : (
        <form onSubmit={finish} className="fy-mcp-paste">
          <SignInLine
            tool={name}
            words={`Open the sign-in page for ${name}, then paste the address you land on.`}
            url={flow.url}
            opened={opened}
            onOpened={() => setOpened(true)}
            renew={async () => {
              try {
                const next = await startSignIn(call, name);
                setFlow(next);
                setOpened(false);
                return next.url;
              } catch (cause) {
                setProblem(sentenceOf(cause));
                return undefined;
              }
            }}
          />
          <input
            className="kt-input"
            aria-label={`The address you land on after signing in to ${name}`}
            placeholder="Paste the address you land on"
            autoComplete="off"
            value={pasted}
            onChange={event => setPasted(event.target.value)}
          />
          <Button size="sm" type="submit" busy={busy} disabled={pasted.trim() === ''}>
            Finish sign-in
          </Button>
        </form>
      )}
      {problem === '' ? null : (
        <p role="alert" className="fy-mcp-problem">
          {problem}
        </p>
      )}
    </div>
  );
}

export function McpPage({ step, call }: { readonly step: StepHost | undefined; readonly call: McpCall }): ReactNode {
  const [stage, setStage] = useState<Stage>({ kind: 'loading' });
  const [ticked, setTicked] = useState<readonly string[]>([]);
  const [where, setWhere] = useState<Readonly<Record<string, Where>>>({});
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [results, setResults] = useState<readonly McpAddResult[]>([]);
  const [busy, setBusy] = useState(false);
  const host = useRef(step);
  host.current = step;

  const load = useCallback(async (): Promise<void> => {
    setStage({ kind: 'loading' });
    try {
      const data = await readPage(call);
      if (data.choices.length > 0) setStage({ kind: 'pick', data });
      else if (data.added.length > 0) setStage({ kind: 'check', data, servers: await readServers(call) });
      else {
        host.current?.skip('not-needed');
        return;
      }
    } catch (cause) {
      setStage({ kind: 'failed', words: sentenceOf(cause) });
    }
    host.current?.ready();
  }, [call]);

  useEffect(() => {
    void load();
  }, [load]);

  const picks: McpPicked[] =
    stage.kind !== 'pick'
      ? []
      : stage.data.choices
          .filter(choice => ticked.includes(choice.key))
          .map(choice => {
            const chosen = where[choice.key] ?? EVERY;
            const name = names[choice.key]?.trim();
            return {
              choice,
              profiles: chosen.layer === 'some' ? chosen.profiles : [],
              ...(name === undefined || name === '' ? {} : { name }),
            };
          });
  const needsProfile = picks.some(pick => {
    const chosen = where[pick.choice.key];
    return chosen?.layer === 'some' && chosen.profiles.length === 0;
  });

  const add = async (): Promise<void> => {
    if (stage.kind !== 'pick') return;
    setBusy(true);
    try {
      const done = await addPicked(call, picks);
      setResults(done);
      // What went in leaves the ticked rows; what was refused stays, with its sentence, to try again.
      setTicked(done.filter(result => !result.ok).map(result => result.key));
      const data = await readPage(call);
      if (done.every(result => result.ok) || data.choices.length === 0)
        setStage({ kind: 'check', data, servers: await readServers(call) });
      else setStage({ kind: 'pick', data });
    } catch (cause) {
      setStage({ kind: 'failed', words: sentenceOf(cause) });
    } finally {
      setBusy(false);
    }
  };

  const testThese = async (wanted: (server: McpServerState) => boolean): Promise<void> => {
    if (stage.kind !== 'check') return;
    setBusy(true);
    const servers = [...stage.servers];
    try {
      for (const [index, server] of servers.entries()) {
        if (!wanted(server)) continue;
        servers[index] = await testServer(call, server);
        setStage({ ...stage, servers: [...servers] });
      }
    } catch (cause) {
      setStage({ kind: 'failed', words: sentenceOf(cause) });
    } finally {
      setBusy(false);
    }
  };

  const signedIn = (name: string): void => {
    if (stage.kind !== 'check') return;
    setStage({
      ...stage,
      servers: stage.servers.map(server => {
        if (server.name !== name) return server;
        const { test: _test, ...untested } = server;
        return { ...untested, signIn: 'done' as const };
      }),
    });
  };

  // "Add" turns into "Test" in the same place, and Test RUNS commands on the computer: a tap meant for the first never counts on the second.
  const settle = useButtonSettle(stage.kind);
  const untested = stage.kind === 'check' ? stage.servers.filter(awaitsTest).length : 0;

  // The footer only goes on: Next is dark until nothing is left to add, sign in to or test, and a line says what is missing.
  // Dark only while something chosen still waits: nothing ticked, or a test that failed, never locks the page.
  const waitsOn: string | null =
    stage.kind === 'pick'
      ? picks.length > 0
        ? 'Press Add for the servers you ticked, or skip for now.'
        : null
      : untested > 0
        ? 'Test the servers first, or skip for now.'
        : null;
  const dark = waitsOn !== null;
  useEffect(() => {
    host.current?.act?.(dark ? { label: 'Next', disabled: true, onClick: () => undefined } : null);
  }, [dark]);

  if (stage.kind === 'loading')
    return <WaitLine mark="data-mcp-wait">Looking for MCP servers on this machine…</WaitLine>;
  if (stage.kind === 'failed')
    return (
      <div className="fy-mcp" data-testid="mcp-step" data-outcome="failed">
        <p role="alert" className="fy-mcp-problem">
          {stage.words}
        </p>
        <div>
          <Button size="sm" onClick={() => void load()} data-mcp-retry="">
            Try again
          </Button>
        </div>
      </div>
    );

  const notes = (
    <>
      {/* What happened to a server that has no row left to say it on. */}
      {results
        .filter(result => result.ok || !stage.data.choices.some(choice => choice.key === result.key))
        .map(result => (
          <p
            key={result.key}
            className={result.ok ? 'fy-mcp-quiet' : 'fy-mcp-problem'}
            role={result.ok ? 'status' : 'alert'}
          >
            {result.words}
          </p>
        ))}
      {stage.data.hasRuntime ? null : (
        <p className="fy-mcp-quiet">No runtime is set up here yet, so no ferret can use a server until one is.</p>
      )}
    </>
  );

  if (stage.kind === 'check')
    return (
      <div className="fy-mcp" data-testid="mcp-step" data-outcome="check">
        {notes}
        {untested > 0 ? (
          <div className="fy-mcp-act">
            <p className="fy-mcp-quiet">Testing runs or calls what is shown under each server.</p>
            <div>
              <Button
                size="sm"
                variant="primary"
                busy={busy}
                busyLabel="Testing…"
                onClick={settle(() => void testThese(awaitsTest))}
                data-mcp-test-all=""
              >
                {`Test ${plural(untested, 'server')}`}
              </Button>
            </div>
          </div>
        ) : null}
        {waitsOn === null ? null : (
          <p className="fy-mcp-quiet" data-mcp-missing="">
            {waitsOn}
          </p>
        )}
        <ul className="fy-mcp-list">
          {stage.servers.map(server => (
            <li
              key={server.name}
              className="fy-mcp-row"
              data-server={server.name}
              data-ok={server.signIn === 'needed' ? undefined : server.test?.ok}
            >
              <p className="fy-mcp-name">{server.name}</p>
              <code className="fy-mcp-runs">{server.runs}</code>
              {server.variables.map(variable => (
                <code key={variable} className="fy-mcp-runs">
                  {variable}
                </code>
              ))}
              {server.note === undefined ? null : (
                <p role="alert" className="fy-mcp-problem">
                  {server.note}
                </p>
              )}
              <ServerState
                server={server}
                busy={busy}
                onAgain={() => void testThese(candidate => candidate.name === server.name)}
              />
              {server.signIn === 'needed' ? (
                <SignIn call={call} name={server.name} onDone={() => signedIn(server.name)} />
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    );

  const options: ChoiceListOption[] = stage.data.choices.map(choice => {
    const result = results.find(candidate => candidate.key === choice.key && !candidate.ok);
    return {
      id: choice.key,
      title: choice.name,
      value: `From ${choice.where}`,
      ...(choice.blocked === undefined ? {} : { status: 'unavailable' as const, reason: choice.blocked }),
      detail: (
        <div className="fy-mcp-detail">
          <code className="fy-mcp-runs">{choice.runs}</code>
          {choice.variables.map(variable => (
            <code key={variable} className="fy-mcp-runs">
              {variable}
            </code>
          ))}
          <WherePicker
            name={choice.name}
            profiles={stage.data.profiles}
            where={where[choice.key] ?? EVERY}
            onChange={next => setWhere(held => ({ ...held, [choice.key]: next }))}
          />
          {result === undefined ? null : (
            <p role="alert" className="fy-mcp-problem">
              {result.words}
            </p>
          )}
          {result?.rename === true ? (
            <input
              className="kt-input"
              aria-label={`Another name for ${choice.name}`}
              placeholder="Another name"
              value={names[choice.key] ?? ''}
              onChange={event => setNames(held => ({ ...held, [choice.key]: event.target.value }))}
            />
          ) : null}
        </div>
      ),
    };
  });

  return (
    <div className="fy-mcp" data-testid="mcp-step" data-outcome="pick">
      {notes}
      <p className="fy-mcp-quiet">Tick the ones to add. Keys are stored as secrets; your files are not changed.</p>
      <ChoiceList
        label="MCP servers to add"
        mode="many"
        value={ticked}
        onChange={setTicked}
        disabled={busy}
        groups={[{ id: 'found', label: 'Found on this machine', options }]}
      />
      <div className="fy-mcp-act">
        <Button
          size="sm"
          variant="primary"
          busy={busy}
          busyLabel="Adding…"
          disabled={needsProfile || picks.length === 0}
          onClick={settle(() => void add())}
          data-mcp-add=""
        >
          {needsProfile
            ? 'Pick a profile'
            : picks.length === 0
              ? 'Add servers'
              : `Add ${plural(picks.length, 'server')}`}
        </Button>
      </div>
      {waitsOn === null ? null : (
        <p className="fy-mcp-quiet" data-mcp-missing="">
          {waitsOn}
        </p>
      )}
      {stage.data.problems.map(problem => (
        <p key={problem} className="fy-mcp-quiet">
          Not read: {problem}
        </p>
      ))}
    </div>
  );
}
