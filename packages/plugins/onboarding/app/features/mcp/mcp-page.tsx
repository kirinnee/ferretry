/**
 * "YOUR MCP SERVERS": one page, two stages. PICK lists what this machine declares and nothing is ticked: ticking a row
 * shows the whole command or address and where it goes (every ferret, or picked profiles), and the footer's one act adds
 * the ticked ones. CHECK lists what is added and what each runs: sign in where a server asks for it, then the footer's
 * act tests the untested ones, which is the yes to starting them.
 * With nothing to pick and nothing added the page skips itself. The shell owns the frame (title, progress, Back, Later);
 * Skip leaves the step without adding anything.
 */
import { ChoiceList, type ChoiceListOption } from '@ferretry/app';
import { Button, ExternalLink, SegmentedChoice } from '@ferretry/app/ui';
import type { StepHost } from '@ferretry/kernel/contract';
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
          <ExternalLink href={flow.url}>Open the sign-in page</ExternalLink>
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

  const testAll = async (): Promise<void> => {
    if (stage.kind !== 'check') return;
    setBusy(true);
    const servers = [...stage.servers];
    try {
      for (const [index, server] of servers.entries()) {
        if (server.test !== undefined) continue;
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

  const untested = stage.kind === 'check' ? stage.servers.filter(server => server.test === undefined).length : 0;

  // The footer's one act. Its handler is read through a ref, so the act is set only when what it SAYS changes.
  const handler = useRef<() => void>(() => undefined);
  const act: { label: string; disabled: boolean } | null =
    stage.kind === 'pick' && picks.length > 0
      ? {
          label: needsProfile ? 'Pick a profile' : `Add ${plural(picks.length, 'server')}`,
          disabled: needsProfile,
        }
      : untested > 0
        ? { label: `Test ${plural(untested, 'server')}`, disabled: false }
        : null;
  handler.current = () => void (stage.kind === 'pick' ? add() : testAll());
  const label = act?.label;
  const disabled = act?.disabled ?? false;
  useEffect(() => {
    host.current?.act?.(
      label === undefined
        ? null
        : {
            label,
            disabled,
            busy,
            busyLabel: label.startsWith('Test') ? 'Testing…' : 'Adding…',
            onClick: () => handler.current(),
            quiet: { label: 'Skip', disabled: busy, onClick: () => host.current?.next() },
          },
    );
  }, [label, disabled, busy]);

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
        {untested > 0 ? <p className="fy-mcp-quiet">Testing runs or calls what is shown under each server.</p> : null}
        <ul className="fy-mcp-list">
          {stage.servers.map(server => (
            <li key={server.name} className="fy-mcp-row" data-server={server.name} data-ok={server.test?.ok}>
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
              <p className="fy-mcp-quiet">
                {server.test?.words ??
                  (server.signIn === 'needed'
                    ? 'Needs a sign-in.'
                    : server.signIn === 'done'
                      ? 'Signed in. Not tested yet.'
                      : 'Not tested yet.')}
              </p>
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
      {stage.data.problems.map(problem => (
        <p key={problem} className="fy-mcp-quiet">
          Not read: {problem}
        </p>
      ))}
    </div>
  );
}
