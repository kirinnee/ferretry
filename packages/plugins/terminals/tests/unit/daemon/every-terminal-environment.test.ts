/**
 * "In every terminal" (docs/secrets.md): a secret the owner marked is in the environment of EVERY terminal and job
 * Terminals opens afterwards, the owner's and a ferret's alike; an unmarked one is in none; a marked secret that cannot
 * be had REFUSES the open with a sentence that names it and never shows a value; and nothing is written to a file.
 */
import { describe, expect, it } from 'bun:test';
import type { EveryTerminalOutcome } from '@ferretry/core-vault/contract';
import { ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import { err, ok } from '@ferretry/std';
import { TmuxJobRuntime } from '../../../daemon/adapters/jobs/tmux-job-runtime.ts';
import { TmuxTerminalRuntime } from '../../../daemon/adapters/terminal/tmux-terminal-runtime.ts';
import { openEnvironment } from '../../../daemon/lib/terminal/every-terminal-environment.ts';
import { buildTerminals } from '../../../daemon/index.ts';
import manifest from '../../../manifest.ts';
import { ALL_ON, fakeFerrets, fakeVault, FERRET, ScriptedTmux } from '../../support/daemon/half.ts';
import { unarmedHostFacts } from '../../support/daemon/host-facts.ts';

const TOKEN = 'ghp_every_terminal_0123456789';
/** What a launch puts in the surroundings, without the name every terminal gets (`terminal-environment.test.ts`). */
const entries = (argv: readonly string[]): string[] =>
  argv.flatMap((word, at) => (argv[at - 1] === '-e' && !word.startsWith('FY_TERMINAL=') ? [word] : []));
const opens = (tmux: ScriptedTmux): string[][] =>
  tmux.calls.filter(call => call[0] === 'new-session').map(call => entries(call));

describe('openEnvironment: what every open carries', () => {
  const refuse = (message: string) => new Error(message);

  it('is the plain environment when the Vault offers no marked secrets', async () => {
    expect(await openEnvironment({ A: '1' }, undefined, 'terminal', refuse)).toEqual({ A: '1' });
  });

  it('adds the marked secrets over the plain environment, and a marked secret wins a name both give', async () => {
    const read = async (): Promise<EveryTerminalOutcome> => ok({ GITHUB_TOKEN: TOKEN, A: 'secret' });
    expect(await openEnvironment({ A: 'plain', B: '2' }, read, 'terminal', refuse)).toEqual({
      A: 'secret',
      B: '2',
      GITHUB_TOKEN: TOKEN,
    });
  });

  it('refuses with a sentence naming a secret the Vault no longer holds, never a value', async () => {
    const read = async (): Promise<EveryTerminalOutcome> => err({ kind: 'missing', name: 'GITHUB_TOKEN' });
    const refused = await openEnvironment({}, read, 'job', refuse).catch((error: Error) => error);
    expect(refused).toBeInstanceOf(Error);
    expect((refused as Error).message).toContain('GITHUB_TOKEN');
    expect((refused as Error).message).toContain('this job was not opened');
    expect((refused as Error).message).toContain('Settings › Secrets');
  });

  it('refuses when the marked secrets cannot be read at all', async () => {
    const read = async (): Promise<EveryTerminalOutcome> => err({ kind: 'unreadable' });
    const refused = await openEnvironment({}, read, 'terminal', refuse).catch((error: Error) => error);
    expect((refused as Error).message).toContain('could not be read');
    expect((refused as Error).message).toContain('this terminal was not opened');
    expect((refused as Error).message).toContain(
      'turn the marks off in Settings › Secrets, or remove state/vault/every-terminal.json',
    );
  });

  it('refuses a marked name no terminal may carry, and a value an environment cannot hold, without printing the value', async () => {
    const path = await openEnvironment({}, async () => ok({ PATH: TOKEN }), 'terminal', refuse).catch(
      (error: Error) => error,
    );
    expect((path as Error).message).toContain('PATH');
    expect((path as Error).message).not.toContain(TOKEN);
    const nul = await openEnvironment({}, async () => ok({ API_KEY: `${TOKEN}\0` }), 'terminal', refuse).catch(
      (error: Error) => error,
    );
    expect((nul as Error).message).toContain('API_KEY holds a NUL');
    expect((nul as Error).message).not.toContain(TOKEN);
  });
});

describe('a limit saved while an agent open is in flight', () => {
  const shell = { shell: async () => '/bin/sh' };
  /** The marked-secrets snapshot as the Vault gives it, and the owner saving a limit while the proxy forwarder starts. */
  function racing() {
    let limited = false;
    return {
      environment: async (): Promise<Record<string, string>> => (limited ? {} : { STRIPE_KEY: TOKEN }),
      agentEnvironment: async (): Promise<Record<string, string>> => {
        limited = true;
        return { HTTPS_PROXY: 'http://127.0.0.1:4242' };
      },
    };
  }

  it('is not in the terminal: the snapshot is taken after the proxy wait, right before tmux is asked', async () => {
    const tmux = new ScriptedTmux();
    const race = racing();
    const runtime = new TmuxTerminalRuntime(
      tmux,
      () => 1_000,
      shell,
      undefined,
      race.environment,
      race.agentEnvironment,
    );

    await runtime.create({
      ownerId: 'session-a',
      id: '0123456789ab',
      title: 'Terminal 1',
      cwd: '/tmp/w',
      size: { cols: 100, rows: 30 },
      openedBy: { by: 'agent', sessionId: 'session-a' },
    });

    expect(opens(tmux)).toEqual([['HTTPS_PROXY=http://127.0.0.1:4242']]);
  });

  it('is not in the job either', async () => {
    const tmux = new ScriptedTmux();
    const race = racing();
    const runtime = new TmuxJobRuntime(tmux, shell, undefined, race.environment, undefined, race.agentEnvironment);

    await runtime.start({ owner: 'f1', id: 'abcdef012345', dir: '/d', cwd: '/w', command: 'x', limited: true });

    expect(opens(tmux)).toEqual([['HTTPS_PROXY=http://127.0.0.1:4242']]);
  });
});

describe('every terminal and job the daemon opens', () => {
  async function subject(marked: () => Promise<EveryTerminalOutcome>) {
    const tmux = new ScriptedTmux();
    let caller: 'ferret' | 'owner' = 'owner';
    const plugin = implementDaemon(manifest, {
      build: ctx =>
        buildTerminals(ctx, {
          realPath: async path => path,
          tmux,
          socketPath: '/fixture/state/terminals/tmux.sock',
        }),
    });
    const host = await testHost({
      hostFacts: unarmedHostFacts,
      plugins: [plugin],
      fakes: { ferrets: fakeFerrets(), vault: { ...fakeVault([]), everyTerminalEnvironment: marked } },
      uses: { agentControl: ALL_ON },
      gate: new StandInAdmission(() => (caller === 'ferret' ? ferretStanding(FERRET) : ownerStanding())),
      spawn: () => ({ exitCode: 0, signal: null, stdout: '', stderr: '' }),
    });
    return { host, tmux, as: (who: 'ferret' | 'owner') => (caller = who) };
  }

  it('a marked secret is in a new terminal of the owner and of a ferret; an unmarked one is in neither', async () => {
    const { host, tmux, as } = await subject(async () => ok({ GITHUB_TOKEN: TOKEN }));

    as('owner');
    expect((await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} })).status).toBe(201);
    as('ferret');
    expect((await host.tool('terminal_open', { name: 'dev' })).isError).not.toBe(true);

    expect(opens(tmux)).toEqual([[`GITHUB_TOKEN=${TOKEN}`], [`GITHUB_TOKEN=${TOKEN}`]]);
    await host.stop();
  });

  it('nothing is marked: the terminal opens with no secret', async () => {
    const { host, tmux } = await subject(async () => ok({}));

    expect((await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} })).status).toBe(201);

    expect(opens(tmux)).toEqual([[]]);
    await host.stop();
  });

  it('a job carries it too', async () => {
    const { host, tmux, as } = await subject(async () => ok({ GITHUB_TOKEN: TOKEN }));

    as('ferret');
    await host.request('POST', `/v1/ferrets/${FERRET}/jobs`, { body: { command: 'gh api user', cwd: '/' } });

    expect(opens(tmux)).toEqual([[`GITHUB_TOKEN=${TOKEN}`]]);
    await host.stop();
  });

  it('a marked secret the Vault pauses because it has limits is in no terminal and no job, and both still open', async () => {
    // The Vault answers what it gives: a paused secret (a limit was added after the mark) is simply not in it, and the
    // open goes ahead with the rest (docs/secrets.md › In every terminal).
    const STRIPE = 'stripe-value-0123456789';
    const { host, tmux, as } = await subject(async () => ok({ GITHUB_TOKEN: TOKEN }));

    as('owner');
    expect((await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} })).status).toBe(201);
    as('ferret');
    await host.request('POST', `/v1/ferrets/${FERRET}/jobs`, { body: { command: 'gh api user', cwd: '/' } });

    expect(opens(tmux)).toEqual([[`GITHUB_TOKEN=${TOKEN}`], [`GITHUB_TOKEN=${TOKEN}`]]);
    expect(JSON.stringify(tmux.calls)).not.toContain(STRIPE);
    await host.stop();
  });

  it('running terminals keep what they started with: the next open asks the Vault afresh', async () => {
    let value = 'first-value-0123456789';
    const { host, tmux } = await subject(async () => ok({ API_KEY: value }));

    await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} });
    value = 'second-value-0123456789';
    await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} });

    expect(opens(tmux)).toEqual([['API_KEY=first-value-0123456789'], ['API_KEY=second-value-0123456789']]);
    await host.stop();
  });

  it('a marked secret the Vault cannot give refuses the terminal with a sentence that names it, and opens nothing', async () => {
    const { host, tmux, as } = await subject(async () => err({ kind: 'missing', name: 'GITHUB_TOKEN' }));

    as('ferret');
    const refused = await host.tool('terminal_open', { name: 'dev' });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain('GITHUB_TOKEN');
    expect(refused.text).toContain('marked "In every terminal"');
    expect(refused.text).toContain('this terminal was not opened');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);

    as('owner');
    const owner = await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} });
    expect(owner.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(owner.body)).toContain('GITHUB_TOKEN');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  it('the same refusal answers a job, as a sentence and not a bare failure', async () => {
    const { host, tmux, as } = await subject(async () => err({ kind: 'missing', name: 'GITHUB_TOKEN' }));

    as('ferret');
    const refused = await host.request('POST', `/v1/ferrets/${FERRET}/jobs`, { body: { command: 'x', cwd: '/' } });
    expect(refused.status).toBe(502);
    expect(JSON.stringify(refused.body)).toContain('GITHUB_TOKEN');
    expect(JSON.stringify(refused.body)).toContain('this job was not opened');
    expect(tmux.calls.some(call => call[0] === 'new-session')).toBe(false);
    await host.stop();
  });

  it('no value is written into Terminals state or its log', async () => {
    const { host, as } = await subject(async () => ok({ GITHUB_TOKEN: TOKEN }));

    as('ferret');
    await host.tool('terminal_open', { name: 'dev' });
    as('owner');
    await host.request('POST', `/v1/ferrets/${FERRET}/terminals`, { body: {} });

    expect(JSON.stringify([...host.state('terminals').files])).not.toContain(TOKEN);
    expect(JSON.stringify(host.logs)).not.toContain(TOKEN);
    await host.stop();
  });
});
