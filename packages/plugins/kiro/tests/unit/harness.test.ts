import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { err } from '@ferretry/std';
import type { FerretId } from '@ferretry/kernel/contract';
import { testHost, fixedClock } from '@ferretry/kernel/testing';
import type { TailFileHarness } from '@ferretry/core-ferrets/contract';
import {
  FakeRunner,
  sampleLaunchSpec,
  emptyChildEnvironment,
  harnessConformance,
} from '@ferretry/core-ferrets/contract/testing';
import { MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import daemon from '../../daemon/index.ts';
import { kiroHarness } from '../../daemon/harness.ts';
import { HarnessConfigSchema, KIRO_CONFIG } from '../../contract/index.ts';
import { SESSION, FAKE_KIRO, LOCAL_KIRO, Probe, fixture, harnessOwner, launched } from '../support/harness-world.ts';

/**
 * The Kiro harness over the shared world (`tests/support/harness-world.ts`), which runs no program: every spawn is answered from
 * fixed text, so discovery proves the harness's parsing and a launch proves the command it builds. The one part that must really
 * RUN something, the built command against the strict fake `kiro-cli`, is the integration file of this name.
 */

harnessConformance('registered Kiro', async () => {
  const f = await fixture();
  return { harness: f.harness, runner: f.runner, spec: f.spec, deliveredCount: () => 0, deliversElsewhere: true };
});

describe('Kiro on the harness kit', () => {
  test('it discovers the binary by its version line and accepts the API-key login only', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    expect(f.harness.runtime?.binary).toBe(FAKE_KIRO);
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    await f.host.stop();
  });
  test('it offers NO package-manager install: the npm package named kiro-cli is a squatter', async () => {
    const f = await fixture();
    expect(f.harness.runtime?.install).toBeUndefined();
    await f.host.stop();
  });
  test('setup can install it: the descriptor carries the pinned installer, and it reports installed or not', async () => {
    const f = await fixture();
    expect(await f.harness.runtime?.models('any')).toEqual({
      choices: [{ id: 'auto', label: 'Auto' }],
      default: 'auto',
    });
    expect(f.harness.runtime?.installer?.command).toContain('3.11.1');
    const installed = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false, signIn: 'api-key' }),
      () => undefined,
      () => undefined,
      async () => ({ installed: true, binary: '/b' }),
    );
    expect(await installed.runtime?.installer?.run()).toMatchObject({ installed: true });
    const refused = kiroHarness(
      f.probe.kernel(),
      () => ({ permissionMode: 'skip', trustWorkspace: false, signIn: 'api-key' }),
      () => undefined,
      () => undefined,
      async () => ({ installed: false, sentence: 'nope' }),
    );
    expect(await refused.runtime?.installer?.run()).toMatchObject({ installed: false });
    await f.host.stop();
  });
  test('an MCP server that still names a Vault secret is refused; one bound to a launch variable is written as that variable only', async () => {
    const f = await fixture();
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow('names a Vault secret');
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${FY_MCPENV_0A1B2C3D_TOKEN}' } } },
      ],
    });
    const file = f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? '';
    expect(file).toContain('${FY_MCPENV_0A1B2C3D_TOKEN}');
    expect(file).not.toContain('secret:');
    await f.host.stop();
  });
  test('the home file holds exactly the catalog MCP hands the launch, with the tools server beside it, and a Vault reference refuses the launch', async () => {
    const f = await fixture();
    await f.harness.prepareHome({
      ...f.spec,
      parts: [
        { kind: 'mcp', name: 'aws', config: { command: 'aws-mcp' } },
        { kind: 'mcp', name: 'docs', config: { type: 'http', url: 'https://docs.example.test/mcp' } },
        // The tools server the harness lane adds: the catalog neither adds nor removes it.
        { kind: 'mcp', name: 'ferretry', config: { command: 'fy', args: ['mcp', 'serve'] } },
      ],
    });
    expect(JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? 'null')).toMatchObject({
      mcpServers: {
        aws: { command: 'aws-mcp', args: [] },
        docs: { url: 'https://docs.example.test/mcp' },
        ferretry: { command: 'fy', args: ['mcp', 'serve'] },
      },
    });
    const written = JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? 'null');
    // Nothing else: no repository server that nobody approved, and no other name.
    expect(Object.keys(written.mcpServers ?? written.mcp.servers)).toEqual(['aws', 'docs', 'ferretry']);
    // The catalog never copies a Vault reference into the file: the launch is refused rather than written partly.
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'vaulted', config: { command: 'bun', env: { TOKEN: '${secret:WORK_TOKEN}' } } }],
      }),
    ).rejects.toThrow('MCP server names a Vault secret');
    await f.host.stop();
  });
  test('a program that is not Kiro (a placeholder that prints another line) is not found', async () => {
    const f = await fixture({ binary: '/bin/echo' });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    await f.host.stop();
  });
  test('a configured binary that no longer exists is "not installed", a start is unavailable and nothing runs', async () => {
    const f = await fixture({ binary: '/nonexistent/kiro-cli' });
    expect(await f.harness.discover()).toEqual({
      found: false,
      reason: expect.stringContaining('Install the Kiro CLI'),
    });
    expect(await f.harness.runtime?.detect()).toMatchObject({ found: false });
    expect(await f.harness.start(f.spec, f.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('with no configured binary it is found on the PATH by name', async () => {
    const f = await fixture({ binary: null });
    expect(await f.harness.discover()).toEqual({ found: true, binary: FAKE_KIRO, version: '3.8.1' });
    expect(f.harness.runtime?.binary).toBe('kiro-cli');
    await f.host.stop();
  });
  test('a copy a person put in ~/.local/bin is found though the daemon PATH never lists it', async () => {
    const f = await fixture({ binary: null, local: true });
    expect(await f.harness.discover()).toEqual({ found: true, binary: LOCAL_KIRO, version: '3.8.1' });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('found nowhere is "not installed", never a throw', async () => {
    const f = await fixture({ binary: null, nowhere: true });
    expect(await f.harness.discover()).toMatchObject({ found: false });
    expect(f.calls.map(call => call.program)).not.toContain('which');
    await f.host.stop();
  });
  test('a ferret id that is not plain, an unsupported MCP server and a sign-in nobody lent are refused', async () => {
    const f = await fixture();
    await expect(f.harness.homeFor('../escape' as never)).rejects.toThrow('plain ferret ID');
    await expect(
      f.harness.prepareHome({
        ...f.spec,
        parts: [{ kind: 'mcp', name: 'bad', config: { command: 'bun', args: [1] } }],
      }),
    ).rejects.toThrow('unsupported MCP command');
    await expect(
      f.harness.prepareHome({ ...f.spec, parts: [{ kind: 'mcp', name: 'bad', config: 'text' }] }),
    ).rejects.toThrow('unsupported MCP server');
    await expect(f.harness.prepareHome({ ...f.spec, credential: {} as never })).rejects.toThrow('could not be linked');
    await f.host.stop();
  });
  test('prepareHome writes steering, MCP and quiet settings under KIRO_HOME, and nothing outside the ferret’s own home', async () => {
    const f = await fixture();
    const plan = await f.harness.prepareHome({
      ...f.spec,
      instructions: [{ id: 'base', text: 'Be brief.' } as never],
      parts: [
        { kind: 'instruction', id: 'test', text: 'Finish the task.' },
        { kind: 'mcp', name: 'local', config: { command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } } },
        {
          kind: 'mcp',
          name: 'remote',
          config: { type: 'http', url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } },
        },
      ],
    });
    const steering = f.host.rootText('agent-homes', 'f1/kiro/steering/AGENTS.md') ?? '';
    expect(steering).toContain('Be brief.');
    expect(steering).toContain('Finish the task.');
    const mcp = JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/mcp.json') ?? 'null');
    expect(mcp.mcpServers.local).toEqual({ command: 'bun', args: ['server.ts'], env: { TEST: 'yes' } });
    expect(mcp.mcpServers.remote).toEqual({ url: 'http://127.0.0.1:7488/mcp', headers: { A: 'b' } });
    const settings = JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/cli.json') ?? 'null');
    expect(settings).toEqual({
      'app.disableAutoupdates': true,
      'chat.greeting.enabled': false,
      'chat.enableNotifications': false,
      'chat.disableTrustAllConfirmation': true,
    });
    expect(plan.files.every(file => file.startsWith(f.spec.home))).toBe(true);
    expect(plan.args).toEqual([]);
    await f.host.stop();
  });
  test('skills are kept in KIRO_HOME’s own skills folder (where Kiro reads them), not beside it', async () => {
    const f = await fixture();
    // A skill no longer chosen is pruned from the folder Kiro reads; the ferret home's top level is never swept.
    f.host.putRoot('agent-homes', 'f1/kiro/skills/dropped/SKILL.md', '# dropped');
    f.host.putRoot('agent-homes', 'f1/skills/other/SKILL.md', '# not Kiro’s');
    await f.harness.prepareHome({ ...f.spec, parts: [] });
    expect(f.host.rootText('agent-homes', 'f1/kiro/skills/dropped/SKILL.md')).toBeUndefined();
    expect(f.host.rootText('agent-homes', 'f1/skills/other/SKILL.md')).toBe('# not Kiro’s');
    await f.host.stop();
  });
  test('it names a tail file for the Tail’s roster and offers NO transcriptStamp or transcriptTail: today’s live readout stays decided from the pane', async () => {
    const f = await fixture();
    expect((f.harness as typeof f.harness & TailFileHarness).tailFile).toBeDefined();
    expect(f.harness.transcriptStamp).toBeUndefined();
    expect(f.harness.transcriptTail).toBeUndefined();
    // No launch bound yet and no runner: nothing to name.
    const none = await fixture({ noAcp: true });
    expect(await (none.harness as typeof none.harness & TailFileHarness).tailFile?.(none.spec.ferret)).toBeUndefined();
    await none.host.stop();
    await f.host.stop();
  });

  test('a ferret on the ACP runner names the runner’s record file and its format, a pane ferret names its own session file, never both', async () => {
    const acp = await fixture({ route: 'acp' });
    expect(await (acp.harness as typeof acp.harness & TailFileHarness).tailFile?.(acp.spec.ferret)).toMatchObject({
      file: `/state/acp/transcripts/${acp.spec.ferret}.0123456789abcdef.jsonl`,
      format: 'acp-v1',
    });
    await acp.host.stop();
    // A runner that runs nothing of this ferret has no file to name, and the pane's session is not named as a stand-in.
    const stranger = await fixture({ route: 'acp', acpRuns: false });
    expect(
      await (stranger.harness as typeof stranger.harness & TailFileHarness).tailFile?.(stranger.spec.ferret),
    ).toBeUndefined();
    await stranger.host.stop();
  });

  test('a start skips approvals, names the model, relocates every Kiro path into the ferret home and records no conversation', async () => {
    const f = await fixture();
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.harness).toBe('kiro');
    expect(run.command.slice(run.command.indexOf(FAKE_KIRO))).toEqual([
      FAKE_KIRO,
      'chat',
      '--trust-all-tools',
      '--model',
      'auto',
      '--effort',
      'high',
    ]);
    for (const name of ['KIRO_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'HOME', 'TMPDIR'])
      expect(run.command.some(part => part.startsWith(`${name}=${f.spec.home}`))).toBe(true);
    expect(run.command).not.toContain('--cloud');
    expect(answer.ok && answer.value.harnessConversation).toBeUndefined();
    await f.host.stop();
  });
  test('a resume names the recorded session; auto permission mode keeps Kiro’s approvals', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    const { run } = await launched(f, 'resume', 'c0ffee00-0000-4000-8000-000000000002');
    expect(run.command.join(' ')).toContain('--resume-id c0ffee00-0000-4000-8000-000000000002');
    expect(run.command).not.toContain('--trust-all-tools');
    expect(run.command).not.toContain('--trust-workspace');
    await f.host.stop();
  });
  test('auto mode never trusts the workspace, so a fresh clone cannot run its own hooks unasked; the owner switch does', async () => {
    const f = await fixture();
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto' });
    expect((await launched(f, 'start')).run.command).not.toContain('--trust-workspace');
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, permissionMode: 'auto', trustWorkspace: true });
    const trusted = (await launched(f, 'start')).run.command;
    expect(trusted).toContain('--trust-workspace');
    expect(trusted).not.toContain('--trust-all-tools');
    await f.host.stop();
  });
  test('it answers MCP’s harness-trust hook with whether a chat launch trusts the workspace, from the live setting', async () => {
    const f = await fixture();
    const [source] = f.trustSources();
    expect(source?.id).toBe('kiro');
    expect(source?.item.trustsWorkspace('kiro')).toBe(false);
    f.host.setConfig('harness-kiro.yaml', { binary: FAKE_KIRO, trustWorkspace: true });
    expect(source?.item.trustsWorkspace('kiro')).toBe(true);
    expect(source?.item.trustsWorkspace('codex')).toBe(false);
    await f.host.stop();
  });
  test('a resume id that could read as a flag is refused before anything runs', async () => {
    const f = await fixture();
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '--cloud')).rejects.toThrow(
      'valid session ID',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('fast mode is refused before anything launches; other harnesses are untouched', async () => {
    const f = await fixture();
    const input = {
      ferret: f.spec.ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      login: 'key',
      folder: '/work',
      by: 'owner',
    } as const;
    expect((await f.probe.decide({ ...input, fast: true })).reason).toContain('fast mode');
    expect(await f.probe.decide(input)).toEqual({ allow: true });
    expect(await f.probe.decide({ ...input, harness: 'codex', fast: true })).toEqual({ allow: true });
    await f.host.stop();
  });
  test('without a captured conversation store it answers empty, not a guess, and delivery goes through Conversation', async () => {
    const f = await fixture({ acpRuns: false });
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect(await f.harness.conversations.list()).toEqual([]);
    expect((await f.harness.deliver(f.spec.ferret, {} as never, { id: 'm1', text: 'hi' })).status).toBe('refused');
    await f.host.stop();
  });
  test('loosening the binary, the permission mode or workspace trust is held; tightening is not', () => {
    const config = (over: { permissionMode?: 'auto' | 'skip'; trustWorkspace?: boolean; binary?: string }) => ({
      permissionMode: 'skip' as const,
      trustWorkspace: false,
      signIn: 'api-key' as const,
      ...over,
    });
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'auto' }), config({ permissionMode: 'skip' }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ permissionMode: 'skip' }), config({ permissionMode: 'auto' }))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ trustWorkspace: true }))).toHaveLength(1);
    expect(KIRO_CONFIG.loosens(config({ trustWorkspace: true }), config({}))).toHaveLength(0);
    expect(KIRO_CONFIG.loosens(config({}), config({ binary: '/other' }))).toHaveLength(1);
  });
});

describe('Kiro over ACP (opt-in; fixtures only — no Kiro is installed where this was built)', () => {
  test('by default it is a pane with no ACP block, and its transcript, usage and stop answer as before', async () => {
    const f = await fixture({ acpRuns: false });
    const { run } = await launched(f, 'start');
    expect(run.acp).toBeUndefined();
    expect(f.harness.runner).toBeUndefined();
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    // A follow of a ferret the ACP runner does not run yields nothing, and ends when its reader stops.
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);
    for await (const _ of f.harness.transcript.follow(f.spec.ferret, abort.signal))
      throw new Error('nothing to follow');
    expect(await f.harness.usage.turns(f.spec.ferret)).toEqual([]);
    expect('inject' in f.harness).toBe(false);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    expect(f.acp.trusted).toEqual([]);
    await f.host.stop();
  });
  test('on the ACP runner a start runs `kiro-cli acp` on the ACP runner with its own model and effort options', async () => {
    const f = await fixture({ route: 'acp' });
    f.spec = { ...f.spec, effort: 'high' } as typeof f.spec;
    const { answer, run } = await launched(f, 'start');
    expect(run.command.at(-1)).toBe('acp');
    expect(run.command).not.toContain('chat');
    expect(run.command).not.toContain('--trust-all-tools');
    expect(run.screenReader).toBeUndefined();
    expect(run.acp).toEqual({
      mcpServers: [],
      resume: 'session/load',
      permissions: 'allow-once',
      config: { model: 'auto', effortLevel: 'high' },
    });
    expect(f.acp.trusted).toEqual([FAKE_KIRO]);
    expect(f.acp.environment).toContain('KIRO_HOME');
    expect(f.acp.environment).toContain('KIRO_DISABLE_TELEMETRY');
    expect(answer.ok && answer.value.harnessConversation).toBe(SESSION);
    // Kiro reads its engine from its settings, which the private home carries.
    expect(JSON.parse(f.host.rootText('agent-homes', 'f1/kiro/settings/cli.json') ?? 'null')).toMatchObject({
      'acp.agentEngine': 'v3',
    });
    await f.host.stop();
  });
  test('a start with neither model nor effort sets no option; auto asks a person; a resume keeps its session', async () => {
    const f = await fixture({ route: 'acp', permissionMode: 'auto', session: undefined });
    const { model: _model, ...rest } = f.spec;
    f.spec = rest as typeof f.spec;
    const started = await launched(f, 'start');
    expect(started.run.acp?.config).toBeUndefined();
    expect(started.run.acp?.permissions).toBe('ask');
    expect(started.answer.ok && started.answer.value.harnessConversation).toBeUndefined();
    const resumed = await launched(f, 'resume', 'kiro-session-0002');
    expect(resumed.answer.ok && resumed.answer.value.harnessConversation).toBe('kiro-session-0002');
    await f.host.stop();
  });
  test('a model only, and the refusals: no runner, a bad effort, a bad model, a bad session, no program', async () => {
    const f = await fixture({ route: 'acp' });
    const modelOnly = await launched(f, 'start');
    expect(modelOnly.run.acp?.config).toEqual({ model: 'auto' });
    const start = (patch: object) =>
      f.harness.start({ ...f.spec, ...patch } as typeof f.spec, f.runner, emptyChildEnvironment());
    await expect(start({ effort: 'extreme' })).rejects.toThrow('effort levels');
    await expect(start({ model: '--bad' })).rejects.toThrow('plain id');
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), '--bad')).rejects.toThrow(
      'valid session ID',
    );
    const none = await fixture({ route: 'acp', noAcp: true });
    await expect(none.harness.start(none.spec, none.runner, emptyChildEnvironment())).rejects.toThrow(
      'ACP runner is not available',
    );
    const missing = await fixture({ route: 'acp', binary: '/nonexistent/kiro-cli' });
    expect(await missing.harness.start(missing.spec, missing.runner, emptyChildEnvironment())).toEqual({
      ok: false,
      error: 'unavailable',
    });
    await f.host.stop();
    await none.host.stop();
    await missing.host.stop();
  });
  test('the transcript, usage, a message and a stop come from the ACP session', async () => {
    const f = await fixture({ route: 'acp' });
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => entry.role)).toEqual(['user', 'assistant']);
    expect(await f.harness.transcript.find(f.spec.ferret, entries[1]?.id ?? '')).toEqual(entries[1]);
    const abort = new AbortController();
    const seen: string[] = [];
    for await (const entry of f.harness.transcript.follow(f.spec.ferret, abort.signal)) {
      seen.push(entry.id);
      if (seen.length === 2) abort.abort();
    }
    expect(seen).toHaveLength(2);
    expect(await f.harness.usage.turns(f.spec.ferret)).toMatchObject([{ inputTokens: 5, outputTokens: 2 }]);
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toEqual({
      id: 'f1:1',
      text: 'wri',
    });
    expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    await f.host.stop();
  });
  test('each ferret follows the runner its record names, not the live setting', async () => {
    // Turned ON after a pane ferret started: it relaunches as the pane it is, and the ACP runner has nothing of it.
    const pane = await fixture({ acpRuns: false });
    const paneRun = (await launched(pane, 'start')).run;
    expect(paneRun.acp).toBeUndefined();
    expect(paneRun.command).toContain('chat');
    expect(paneRun.screenReader).toBeDefined();
    expect(await pane.harness.transcript.read(pane.spec.ferret)).toEqual([]);
    expect(await pane.harness.replyDraft?.(pane.spec.ferret, new AbortController().signal)).toBeUndefined();
    // Turned OFF after an ACP ferret started: it stays an ACP ferret and its conversation still reads.
    const ferret = await fixture({ route: 'acp' });
    const ferretRun = (await launched(ferret, 'resume', 'kiro-session-0002')).run;
    expect(ferretRun.command.at(-1)).toBe('acp');
    expect(ferretRun.acp?.resume).toBe('session/load');
    expect((await ferret.harness.transcript.read(ferret.spec.ferret)).map(entry => entry.role)).toEqual([
      'user',
      'assistant',
    ]);
    expect(ferret.harness.runner).toBeUndefined();
    // Ferrets decides how a message is sent by whether the harness HAS an `inject`: none is offered, so a default pane ferret's
    // sends are base's, and Stop is named for every ferret (never from the setting), so an ACP ferret keeps it with the setting off.
    for (const f of [pane, ferret]) {
      expect('inject' in f.harness).toBe(false);
      expect(f.harness.turnStop).toEqual({ key: 'Escape', safeWhenIdle: false });
    }
    await pane.host.stop();
    await ferret.host.stop();
  });
  test('without the ACP runner a ferret has no draft', async () => {
    const f = await fixture({ route: 'acp', noAcp: true });
    expect(await f.harness.replyDraft?.(f.spec.ferret, new AbortController().signal)).toBeUndefined();
    await f.host.stop();
  });
});

describe('Kiro’s start decision: a Kiro API-key login, or one plain sentence', () => {
  const ask = (login: string | undefined) =>
    ({
      ferret: sampleLaunchSpec().ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
      login,
    }) as const;
  test('no login is refused in one sentence and nothing is started to print "Not logged in"', async () => {
    const f = await fixture();
    const answer = await f.probe.decide(ask(undefined));
    expect(answer.allow).toBe(false);
    expect(answer.reason).toBe(
      'Kiro is not signed in on this computer. Press "Sign in to Kiro" in Settings, Logins, Add login, then start again',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });
  test('a login Kiro cannot spend is refused with Logins’ own sentence; one it can is allowed', async () => {
    const refused = await fixture({ refusal: 'Login key cannot be spent by kiro' });
    expect(await refused.probe.decide(ask('key'))).toMatchObject({
      allow: false,
      reason: 'Login key cannot be spent by kiro',
    });
    await refused.host.stop();
    const allowed = await fixture();
    expect(await allowed.probe.decide(ask('key'))).toEqual({ allow: true });
    await allowed.host.stop();
  });
  test('without a Logins half at all it is refused the same way, and another harness is nobody’s business', async () => {
    const host = await testHost({ plugins: [harnessOwner, daemon], clock: fixedClock('2026-12-02T08:00:00Z') });
    const probe = host.provided(Probe);
    expect((await probe.decide(ask('key'))).allow).toBe(false);
    expect(await probe.decide({ ...ask(undefined), harness: 'claude-code' })).toEqual({ allow: true });
    await host.stop();
  });
});

describe('the Kiro transcript is Kiro’s own saved conversation in the ferret’s private KIRO_HOME', () => {
  const MESSAGES = readFileSync(new URL('../fixtures/session/messages.jsonl', import.meta.url), 'utf8');
  const SESSION_JSON = readFileSync(new URL('../fixtures/session/session.json', import.meta.url), 'utf8');
  /** What `session.json` says: the launch's folder (`/work/project`, the sample launch's) unless another one is named. */
  const session = (changed: string, id = 'sess_4ea5c042-addd-4581-a6b1-6e63bc6c953c', folder = '/work/project') =>
    SESSION_JSON.replace(/"id": ?"[^"]+"/u, `"id": "${id}"`)
      .replace(/"workspacePaths": ?\[[^\]]*\]/u, `"workspacePaths": [${JSON.stringify(folder)}]`)
      .replace(/"createdAt": ?"[^"]+"/u, `"createdAt": "${changed}"`)
      .replace(/"lastModifiedAt": ?"[^"]+"/u, `"lastModifiedAt": "${changed}"`);
  /** Plants what `kiro-cli` writes: `<KIRO_HOME>/sessions/<workspace hash>/sess_<uuid>/{session.json,messages.jsonl}`. */
  const plant = (
    f: Awaited<ReturnType<typeof fixture>>,
    id: string,
    changed: string,
    body = MESSAGES,
    hash = 'd99a65eea9039456',
    folder = '/work/project',
  ) => {
    const at = `${f.spec.ferret}/kiro/sessions/${hash}/${id}`;
    f.host.putRoot('agent-homes', `${at}/session.json`, session(changed, id, folder));
    f.host.putRoot('agent-homes', `${at}/messages.jsonl`, body);
  };

  /** The pane's launch: Kiro's TUI never reports its session id, so the harness records what was already saved (and any id it was told to resume). */
  const launch = async (f: Awaited<ReturnType<typeof fixture>>, resume?: string) => {
    await launched(f, resume === undefined ? 'start' : 'resume', resume);
  };

  test('before any launch the id of the pane\u2019s conversation is unknown, so nothing is read (never the newest file)', async () => {
    const f = await fixture({ noAcp: true });
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    await f.host.stop();
  });

  test('a FRESH launch never returns the previous chat: what was saved before it is passed over until the pane saves its own', async () => {
    const f = await fixture({ noAcp: true });
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_previous', '2026-12-17T08:00:00.000Z', reply('previous'));
    await launch(f);
    // The pane has not saved anything yet: empty, not the previous chat.
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'r-previous')).toBeUndefined();
    plant(f, 'sess_fresh', '2026-12-17T09:30:00.000Z', reply('fresh'), 'bbbbbbbbbbbbbbbb');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['fresh']);
    // The previous chat is edited later (another pane, a tool): it is still not this launch's.
    plant(f, 'sess_previous', '2026-12-17T10:00:00.000Z', reply('previous again'));
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['fresh']);
    await f.host.stop();
  });

  test('RESUMING an older session returns that one, not the newer chat; an id nothing saved reads as empty', async () => {
    const f = await fixture({ noAcp: true });
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_older', '2026-12-17T08:00:00.000Z', reply('older'), 'aaaaaaaaaaaaaaaa');
    plant(f, 'sess_newer', '2026-12-17T09:30:00.000Z', reply('newer'), 'bbbbbbbbbbbbbbbb');
    await launch(f, 'sess_older');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['older']);
    // A bare id is how a person may have recorded it: Kiro's folder carries the `sess_` prefix.
    await launch(f, 'newer');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['newer']);
    await launch(f, 'sess_missing');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    await f.host.stop();
  });

  test('a launch record that is not one this reader wrote is "unknown", never a guess', async () => {
    const f = await fixture({ noAcp: true });
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    for (const bad of ['not json', '{"known":"x"}', '{"resume":"has space","known":[]}', '[]']) {
      f.host.putRoot('agent-homes', `${f.spec.ferret}/launch.json`, bad);
      expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    }
    await f.host.stop();
  });

  test('the reply and the prompt that asked for it come back, newest last, and can be paged and found by id', async () => {
    const f = await fixture({ noAcp: true });
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    const entries = await f.harness.transcript.read(f.spec.ferret);
    expect(entries.map(entry => [entry.role, entry.text?.slice(0, 20)])).toEqual([
      ['user', 'reply with ok'],
      ['assistant', 'Ok'],
      ['user', 'line one\nrun the she'],
      ['tool', 'Run Command: touch /'],
      ['tool', 'Output:\nThe user rej'],
      ['assistant', 'The command was reje'],
    ]);
    const second = entries[1]?.id as string;
    expect((await f.harness.transcript.read(f.spec.ferret, second, 2)).map(entry => entry.role)).toEqual([
      'user',
      'tool',
    ]);
    expect(await f.harness.transcript.read(f.spec.ferret, second)).toHaveLength(4);
    expect(await f.harness.transcript.read(f.spec.ferret, 'nope')).toEqual([]);
    expect((await f.harness.transcript.find(f.spec.ferret, second))?.text).toBe('Ok');
    expect(await f.harness.transcript.find(f.spec.ferret, 'nope')).toBeUndefined();
    await f.host.stop();
  });

  test('with several conversations saved since the launch the first one it saved is the pane\u2019s', async () => {
    const f = await fixture({ noAcp: true });
    await launch(f);
    const reply = (text: string) =>
      `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
    plant(f, 'sess_old', '2026-12-17T08:00:00.000Z', reply('old'), 'aaaaaaaaaaaaaaaa');
    plant(f, 'sess_new', '2026-12-17T09:30:00.000Z', reply('new'), 'bbbbbbbbbbbbbbbb');
    plant(f, 'sess_mid', '2026-12-17T08:30:00.000Z', reply('mid'), 'aaaaaaaaaaaaaaaa');
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['old']);
    await f.host.stop();
  });

  test('a session folder that is half-written at launch is still "already there": its messages arriving later never become the pane’s', async () => {
    const f = await fixture({ noAcp: true });
    const at = `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_previous`;
    // At launch only session.json exists (the previous chat's messages.jsonl is not on disk yet), and an empty folder too.
    f.host.putRoot('agent-homes', `${at}/session.json`, session('2026-12-17T08:00:00.000Z', 'sess_previous'));
    f.host.putRoot('agent-homes', `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/notes.txt`, 'x');
    await launch(f);
    f.host.putRoot('agent-homes', `${at}/messages.jsonl`, MESSAGES);
    f.host.putRoot(
      'agent-homes',
      `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/session.json`,
      session('2026-12-17T08:30:00.000Z', 'sess_unwritten'),
    );
    f.host.putRoot(
      'agent-homes',
      `${f.spec.ferret}/kiro/sessions/aaaaaaaaaaaaaaaa/sess_unwritten/messages.jsonl`,
      MESSAGES,
    );
    // Neither is the pane's: the new session cannot be identified, so the transcript is empty.
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    // The pane's own, saved after the launch, is the one that is read.
    plant(f, 'sess_fresh', '2026-12-17T09:30:00.000Z', MESSAGES, 'bbbbbbbbbbbbbbbb');
    expect((await f.harness.transcript.read(f.spec.ferret)).length).toBeGreaterThan(0);
    await f.host.stop();
  });

  test('a folder with nothing readable in it, a history file and an unreadable session are passed over, never guessed from', async () => {
    const f = await fixture({ noAcp: true });
    await launch(f);
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    const at = `${f.spec.ferret}/kiro/sessions`;
    f.host.putRoot('agent-homes', `${at}/cli/sess_a.history`, 'reply with ok\n');
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/sess_broken/session.json`, 'not json');
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/sess_broken/messages.jsonl`, MESSAGES);
    f.host.putRoot(
      'agent-homes',
      `${at}/hashhashhashhash/sess_nomessages/session.json`,
      session('2026-12-17T10:00:00.000Z', 'sess_nomessages'),
    );
    f.host.putRoot('agent-homes', `${at}/hashhashhashhash/notes.txt`, 'a file where a session folder would be');
    expect(await f.harness.transcript.read(f.spec.ferret)).toEqual([]);
    expect(await f.harness.transcript.find(f.spec.ferret, 'x')).toBeUndefined();
    await f.host.stop();
  });

  test('another ferret’s conversation is never reached', async () => {
    const f = await fixture({ noAcp: true });
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    expect(await f.harness.transcript.read('someone-else' as FerretId)).toEqual([]);
    await f.host.stop();
  });

  test('a planted secret in the conversation is masked, through the sliced scan when the Vault has one', async () => {
    for (const sliced of [false, true]) {
      const gauge = { sliced: 0 };
      const f = await fixture({ noAcp: true, redaction: standIn(gauge, sliced) });
      await launch(f);
      const leaked = `${JSON.stringify({ id: 'u9', timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'user', content: `key ${SECRET} end` } })}\n`;
      plant(f, 'sess_a', '2026-12-17T08:24:55.312Z', leaked);
      const text = JSON.stringify(await f.harness.transcript.read(f.spec.ferret));
      expect(text).not.toContain(SECRET);
      expect(text).toContain(MASKED);
      expect(gauge.sliced > 0).toBe(sliced);
      await f.host.stop();
    }
  });

  test('following yields each entry once as the file grows, and ends when it is told to stop', async () => {
    const f = await fixture({ noAcp: true });
    await launch(f);
    plant(f, 'sess_a', '2026-12-17T08:24:55.312Z');
    const stop = new AbortController();
    const seen: string[] = [];
    const done = (async () => {
      for await (const entry of f.harness.transcript.follow(f.spec.ferret, stop.signal)) {
        seen.push(entry.text?.slice(0, 5) ?? '');
        if (seen.length === 6) {
          // The file grows: a new reply is written; the next poll yields only it.
          plant(
            f,
            'sess_a',
            '2026-12-17T08:25:00.000Z',
            `${MESSAGES}${JSON.stringify({ id: 'late', timestamp: '2026-12-17T08:25:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: 'later' } })}\n`,
          );
        }
        if (seen.length === 7) stop.abort();
      }
    })();
    while (seen.length < 7) {
      await f.clock.advance(1000);
      await Bun.sleep(0);
    }
    await done;
    expect(seen.at(-1)).toBe('later');
    await f.host.stop();
  });

  test('stopping before the first read or between polls ends the follow quietly', async () => {
    const f = await fixture({ noAcp: true });
    const before = new AbortController();
    before.abort();
    for await (const _entry of f.harness.transcript.follow(f.spec.ferret, before.signal))
      throw new Error('nothing to yield');
    const stop = new AbortController();
    const run = (async () => {
      for await (const _entry of f.harness.transcript.follow(f.spec.ferret, stop.signal))
        throw new Error('nothing to yield');
    })();
    await Bun.sleep(0);
    stop.abort();
    await f.clock.advance(2000);
    await run;
    await f.host.stop();
  });
});

describe('Kiro picks its runner from the runtime’s channel (docs/reply-streaming.md)', () => {
  test('it declares what was measured: Kiro 3.11.1 streams over ACP and has a pane to fall back to', async () => {
    const f = await fixture();
    expect(f.harness.facts.protocol).toEqual({
      kind: 'acp',
      streams: true,
      typedRoute: true,
      evidence: expect.stringContaining('3.11.1'),
    });
    await f.host.stop();
  });
  test('a runtime whose channel resolved to protocol gets the ACP runner, one that resolved to typed gets the pane', async () => {
    const f = await fixture({ channels: { live: 'protocol', normal: 'typed' } });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    await f.host.stop();
  });
  test('no answer means the pane: no runtime, an unknown runtime, no Runtimes half, a failed read, no ACP runner', async () => {
    const f = await fixture({ channels: { live: 'protocol' } });
    expect(await f.harness.runnerFor?.(undefined)).toBeUndefined();
    expect(await f.harness.runnerFor?.('other')).toBeUndefined();
    const alone = await fixture();
    expect(await alone.harness.runnerFor?.('live')).toBeUndefined();
    const broken = await fixture({ catalogFails: true });
    await expect(broken.harness.runnerFor?.('live')).rejects.toThrow('not readable');
    const noAcp = await fixture({ channels: { live: 'protocol' }, noAcp: true });
    expect(await noAcp.harness.runnerFor?.('live')).toBeUndefined();
    for (const x of [f, alone, broken, noAcp]) await x.host.stop();
  });
  test('an `acp:` line in harness-kiro.yaml is dropped on read, and turns nothing on', async () => {
    const f = await fixture({ staleAcpLine: true, channels: { normal: 'typed' } });
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    expect((await launched(f, 'start')).run.acp).toBeUndefined();
    expect(HarnessConfigSchema.parse({ acp: true, permissionMode: 'auto' })).toEqual({
      permissionMode: 'auto',
      signIn: 'api-key',
      trustWorkspace: false,
    });
    expect(() => HarnessConfigSchema.parse({ nonsense: true })).toThrow();
    await f.host.stop();
  });
  test('a ferret created on ACP keeps its runner after the runtime says typed', async () => {
    const channels: Record<string, 'typed' | 'protocol'> = { live: 'protocol' };
    const f = await fixture({ channels, route: 'acp' });
    expect(await f.harness.runnerFor?.('live')).toBe('acp');
    channels.live = 'typed';
    expect(await f.harness.runnerFor?.('live')).toBeUndefined();
    // Its launch reads the runner its record names, never the runtime again.
    const started = await launched(f, 'start');
    expect(started.run.command.at(-1)).toBe('acp');
    expect(started.run.acp?.resume).toBe('session/load');
    const resumed = await launched(f, 'resume', 'kiro-session-0002');
    expect(resumed.run.command.at(-1)).toBe('acp');
    await f.host.stop();
  });
});

describe('Kiro on this machine’s own sign-in (a Google or other browser login made once with `kiro-cli login`)', () => {
  const ask = (login?: string, fast?: boolean) =>
    ({
      ferret: sampleLaunchSpec().ferret,
      name: 'Fern',
      role: 'lead',
      harness: 'kiro',
      folder: '/work',
      by: 'owner',
      ...(login === undefined ? {} : { login }),
      ...(fast === undefined ? {} : { fast }),
    }) as const;
  const whoamiCalls = (f: Awaited<ReturnType<typeof fixture>>) => f.calls.filter(call => call.args[0] === 'whoami');

  test('it is off unless the owner turns it on: the API-key login stays the one sign-in, and no machine sign-in runtime exists', async () => {
    const f = await fixture();
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBeUndefined();
    await f.host.stop();
  });

  test('turned on, it is one more sign-in: a runtime on a key still takes its key', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(f.harness.accepts).toEqual(['api-key']);
    expect(f.harness.runtime?.signIn).toBe('machine');
    await f.host.stop();
  });

  test('a start is allowed when kiro-cli itself says the machine is signed in, asked with the ferret’s own isolation and the host data folder', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ask())).toEqual({ allow: true });
    const [call] = whoamiCalls(f);
    expect(call?.program).toBe(FAKE_KIRO);
    expect(call?.args).toEqual(['whoami']);
    const env = call?.env as Record<string, string>;
    // Where Linux kiro-cli keeps its sign-in (`<XDG data home>/kiro-cli/data.sqlite3`, measured): the owner's, never a copy of it.
    expect(env.XDG_DATA_HOME).toBe('/home/owner/.local/share');
    expect(env.HOME?.endsWith('/probe/home')).toBe(true);
    expect(env.KIRO_HOME?.endsWith('/probe/kiro')).toBe(true);
    expect(env.KIRO_API_KEY).toBeUndefined();
    expect(Object.keys(env).sort()).toEqual([
      'HOME',
      'KIRO_DISABLE_TELEMETRY',
      'KIRO_HOME',
      'KIRO_NO_AUTO_UPDATE',
      'TMPDIR',
      'XDG_CACHE_HOME',
      'XDG_CONFIG_HOME',
      'XDG_DATA_HOME',
      'XDG_RUNTIME_DIR',
      'XDG_STATE_HOME',
    ]);
    await f.host.stop();
  });

  test('whoami is an exit-only probe: its streams are ignored at spawn, so the account it prints never enters this process', async () => {
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ask())).toEqual({ allow: true });
    const [call] = whoamiCalls(f);
    expect(call?.discardOutput).toBe(true);
    await f.host.stop();
  });

  test('the answer is a fixed sentence: the account kiro-cli names is never read, logged or returned', async () => {
    const f = await fixture({ signIn: 'host' });
    const answer = await f.probe.decide(ask());
    expect(JSON.stringify(answer)).not.toContain('someone@example.com');
    const out = await fixture({ signIn: 'host', whoami: 'signed-out' });
    const refused = await out.probe.decide(ask());
    expect(refused).toEqual({
      allow: false,
      reason:
        'Kiro is not signed in on this computer. Press "Sign in to Kiro" in Settings, Logins, Add login, then start again',
    });
    for (const world of [f, out]) await world.host.stop();
  });

  test('an ended ferret with no login goes on with this computer’s sign-in while that is allowed, and with nothing else', async () => {
    const ended = { ...ask(), by: 'resume' } as const;
    const f = await fixture({ signIn: 'host' });
    expect(await f.probe.decide(ended)).toEqual({ allow: true });
    const off = await fixture({ whoami: 'signed-in' });
    expect((await off.probe.decide(ended)).reason).toContain('not signed in on this computer');
    expect(whoamiCalls(off)).toEqual([]);
    for (const world of [f, off]) await world.host.stop();
  });

  test('a ferret on a key spends its key while others spend this computer’s sign-in; a fast start, or a Kiro that cannot run at all, is refused plainly', async () => {
    const f = await fixture({ signIn: 'host', whoami: 'signed-out' });
    expect(await f.probe.decide(ask('key'))).toEqual({ allow: true });
    expect(whoamiCalls(f)).toEqual([]);
    Object.assign(f.spec, { login: 'key' });
    const { run: keyed } = await launched(f, 'start');
    expect(keyed.command.some(part => part.startsWith(`XDG_DATA_HOME=${f.spec.home}/`))).toBe(true);
    expect(keyed.command).not.toContain('KIRO_API_KEY');
    expect(await f.probe.decide(ask(undefined, true))).toMatchObject({ allow: false, code: 'unservable_model' });
    const throws = await fixture({ signIn: 'host', whoami: 'throws' });
    expect(await throws.probe.decide(ask())).toMatchObject({
      allow: false,
      reason: expect.stringContaining('not signed in'),
    });
    const missing = await fixture({ signIn: 'host', binary: '/nonexistent/kiro-cli' });
    expect(await missing.probe.decide(ask())).toMatchObject({
      allow: false,
      reason: expect.stringContaining('not signed in'),
    });
    for (const world of [f, throws, missing]) await world.host.stop();
  });

  test('a launch keeps every private path private, except the data folder that holds the sign-in, which is the host’s', async () => {
    const f = await fixture({ signIn: 'host' });
    const { run } = await launched(f, 'start');
    const env = Object.fromEntries(
      run.command
        .filter(part => /^[A-Z_]+=/u.test(part))
        .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
    );
    expect(env.XDG_DATA_HOME).toBe('/home/owner/.local/share');
    for (const name of [
      'KIRO_HOME',
      'HOME',
      'XDG_CONFIG_HOME',
      'XDG_STATE_HOME',
      'XDG_CACHE_HOME',
      'XDG_RUNTIME_DIR',
      'TMPDIR',
    ])
      expect(env[name]?.startsWith(f.spec.home)).toBe(true);
    // The browser sign-in is spent, so no key may stand beside it: it is taken out at the command itself.
    expect(run.command[run.command.indexOf('KIRO_API_KEY') - 1]).toBe('-u');
    await f.host.stop();
  });

  test('a launch is refused before anything starts when the machine is not signed in', async () => {
    const f = await fixture({ signIn: 'host', whoami: 'signed-out' });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow(
      'not signed in on this computer',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  });

  test('the host data folder is where the owner says, when the sign-in is not under ~/.local/share', async () => {
    const f = await fixture({ signIn: 'host', hostDataHome: '/data/owner/xdg' });
    await f.probe.decide(ask());
    expect((whoamiCalls(f)[0]?.env as Record<string, string> | undefined)?.XDG_DATA_HOME).toBe('/data/owner/xdg');
    const { run } = await launched(f, 'start');
    expect(run.command).toContain('XDG_DATA_HOME=/data/owner/xdg');
    await f.host.stop();
  });

  test('an API-key start is unchanged: private data folder, and no whoami is ever run', async () => {
    const f = await fixture();
    const { run } = await launched(f, 'start');
    expect(run.command.some(part => part.startsWith(`XDG_DATA_HOME=${f.spec.home}/`))).toBe(true);
    expect(whoamiCalls(f)).toEqual([]);
    await f.host.stop();
  });
});

test('a default runtime keeps the untrusted pane; trusted defaults follow the resolved channel', async () => {
  for (const trustWorkspace of [false, true]) {
    const f = await fixture({ channels: { live: 'protocol', normal: 'typed' }, asked: 'default', trustWorkspace });
    expect(await f.harness.runnerFor?.('live')).toBe(trustWorkspace ? 'acp' : undefined);
    expect(await f.harness.runnerFor?.('normal')).toBeUndefined();
    await f.host.stop();
  }
});
test('an explicitly requested protocol may use ACP with workspace trust off', async () => {
  const f = await fixture({ channels: { live: 'protocol' }, asked: 'protocol', trustWorkspace: false });
  expect(await f.harness.runnerFor?.('live')).toBe('acp');
  await f.host.stop();
});

test('MCP disabled refuses Kiro on both routes before the runner starts', async () => {
  for (const route of ['acp', 'tmux'] as const) {
    const f = await fixture({ route, noMcp: true });
    await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow('enable the MCP plugin');
    await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'session')).rejects.toThrow(
      'enable the MCP plugin',
    );
    expect(f.runner.starts).toBe(0);
    await f.host.stop();
  }
});

test('a harness without the gate availability port fails closed', async () => {
  const f = await fixture();
  const bare = kiroHarness(
    f.probe.kernel(),
    () => ({ permissionMode: 'skip', trustWorkspace: false, signIn: 'api-key' }),
    () => undefined,
    () => undefined,
  );
  await expect(bare.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow('enable the MCP plugin');
  expect(f.runner.starts).toBe(0);
  await f.host.stop();
});

test('missing MCP refuses Kiro in the resume preflight before a live runner is released', async () => {
  const f = await fixture({ noMcp: true });
  const before = f.runner.starts;
  const live = f.runner.adoptable(f.spec.ferret);
  const answer = await f.probe.decide({
    ferret: f.spec.ferret,
    name: 'Fern',
    role: 'lead',
    harness: 'kiro',
    folder: '/work',
    login: 'key',
    by: 'resume',
  });
  expect(await f.runner.alive(live, f.spec.ferret)).toBe(true);
  expect(answer.allow).toBe(false);
  expect(answer.reason).toContain('leave Simple mode');
  expect(f.runner.starts).toBe(before);
  await f.host.stop();
});

describe('Kiro’s conversation is bound to the launch that made it, and only a proven session is ever read', () => {
  const MESSAGES = readFileSync(new URL('../fixtures/session/messages.jsonl', import.meta.url), 'utf8');
  const FOLDER = '/work/project';
  type World = Awaited<ReturnType<typeof fixture>>;
  const said = (text: string) =>
    `${JSON.stringify({ id: `r-${text}`, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
  const info = (id: string, at: string, folder = FOLDER, named = id) =>
    JSON.stringify({ id: named, createdAt: at, lastModifiedAt: at, workspacePaths: [folder] });
  /** Plants one saved session, each file only when it is given: Kiro writes them one after another. */
  const plant = (f: World, id: string, files: { session?: string; messages?: string }, hash = 'aaaaaaaaaaaaaaaa') => {
    const at = `${f.spec.ferret}/kiro/sessions/${hash}/${id}`;
    if (files.session !== undefined) f.host.putRoot('agent-homes', `${at}/session.json`, files.session);
    if (files.messages !== undefined) f.host.putRoot('agent-homes', `${at}/messages.jsonl`, files.messages);
  };
  const texts = async (f: World) => (await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text);
  const bindingText = (f: World) => f.host.rootText('agent-homes', `${f.spec.ferret}/launch.json`);

  test('two new sessions saved one file at a time: the first one is waited for, then pinned, and a later chat never takes its place', async () => {
    const f = await fixture({ noAcp: true });
    await launched(f, 'start');
    // The later chat is complete while the earlier one has not written its session.json yet: nothing is served.
    plant(f, 'sess_later', { session: info('sess_later', '2026-12-17T09:30:00.000Z'), messages: said('later') });
    plant(f, 'sess_first', { messages: said('first') });
    expect(await texts(f)).toEqual([]);
    // The earlier one completes: it is the pane's, whatever order the files arrived in.
    plant(f, 'sess_first', { session: info('sess_first', '2026-12-17T09:00:00.000Z') });
    expect(await texts(f)).toEqual(['first']);
    expect(JSON.parse(bindingText(f) ?? 'null')).toMatchObject({
      session: 'kiro/sessions/aaaaaaaaaaaaaaaa/sess_first',
    });
    // A third chat, even an older-looking one, cannot swap it out once it is pinned.
    plant(f, 'sess_oldest', { session: info('sess_oldest', '2026-12-17T08:00:00.000Z'), messages: said('oldest') });
    expect(await texts(f)).toEqual(['first']);
    await f.host.stop();
  });

  test('a session saved for another folder, or whose own file names another id, is never the pane’s', async () => {
    const f = await fixture({ noAcp: true });
    await launched(f, 'start');
    plant(f, 'sess_elsewhere', {
      session: info('sess_elsewhere', '2026-12-17T09:00:00.000Z', '/work/other'),
      messages: said('elsewhere'),
    });
    plant(f, 'sess_folder', {
      session: info('sess_folder', '2026-12-17T09:01:00.000Z', FOLDER, 'sess_renamed'),
      messages: said('renamed'),
    });
    expect(await texts(f)).toEqual([]);
    plant(f, 'sess_mine', {
      session: info('sess_mine', '2026-12-17T09:02:00.000Z', `${FOLDER}/`),
      messages: said('mine'),
    });
    expect(await texts(f)).toEqual(['mine']);
    await f.host.stop();
  });

  test('an unrelated session whose file is refused as too large does not block a resume (a new chat: the integration tier, real roots)', async () => {
    const f = await fixture({ noAcp: true });
    plant(f, 'sess_target', { session: info('sess_target', '2026-12-17T08:00:00.000Z'), messages: said('target') });
    plant(f, 'sess_huge', { session: 'x'.repeat(1024 * 1024 + 1), messages: said('huge') }, 'bbbbbbbbbbbbbbbb');
    await launched(f, 'resume', 'sess_target');
    expect(await texts(f)).toEqual(['target']);
    await f.host.stop();
  });

  test('a resume names its own session: the unrelated half-written ones around it are never read', async () => {
    const f = await fixture({ noAcp: true });
    plant(f, 'sess_target', { session: info('sess_target', '2026-12-17T08:00:00.000Z'), messages: said('target') });
    plant(f, 'sess_torn', { session: '{"id":' }, 'bbbbbbbbbbbbbbbb');
    await launched(f, 'resume', 'target');
    expect(await texts(f)).toEqual(['target']);
    // A resumed session saved for another folder is not this launch's.
    const g = await fixture({ noAcp: true });
    plant(g, 'sess_target', {
      session: info('sess_target', '2026-12-17T08:00:00.000Z', '/work/other'),
      messages: said('x'),
    });
    await launched(g, 'resume', 'sess_target');
    expect(await texts(g)).toEqual([]);
    await f.host.stop();
    await g.host.stop();
  });

  test('a start that fails leaves the history the ferret already had; the retry binds afresh', async () => {
    const f = await fixture({ noAcp: true });
    plant(f, 'sess_old', { session: info('sess_old', '2026-12-17T08:00:00.000Z'), messages: said('old') });
    await launched(f, 'resume', 'sess_old');
    expect(await texts(f)).toEqual(['old']);
    const committed = bindingText(f);
    // The relaunch is refused by the runner: nothing about the visible conversation moves.
    const refusing = new FakeRunner();
    refusing.start = async () => err('unavailable' as never);
    expect((await f.harness.start(f.spec, refusing, emptyChildEnvironment())).ok).toBe(false);
    const thrower = new FakeRunner();
    thrower.start = async () => {
      throw new Error('tmux died');
    };
    await expect(f.harness.start(f.spec, thrower, emptyChildEnvironment())).rejects.toThrow('tmux died');
    expect(bindingText(f)).toBe(committed);
    expect(await texts(f)).toEqual(['old']);
    // The retry starts a new chat: the old one stays behind, and the new one is the pane's once it is saved.
    await launched(f, 'start');
    expect(await texts(f)).toEqual([]);
    plant(f, 'sess_new', { session: info('sess_new', '2026-12-17T09:00:00.000Z'), messages: said('new') });
    expect(await texts(f)).toEqual(['new']);
    await f.host.stop();
  });

  test('a pinned session whose messages file is gone reads as empty, never as another chat', async () => {
    const f = await fixture({ noAcp: true });
    await launched(f, 'start');
    plant(f, 'sess_a', { session: info('sess_a', '2026-12-17T09:00:00.000Z') });
    expect(await texts(f)).toEqual([]);
    plant(f, 'sess_b', { session: info('sess_b', '2026-12-17T09:10:00.000Z'), messages: said('b') });
    expect(await texts(f)).toEqual([]);
    plant(f, 'sess_a', { messages: MESSAGES });
    expect((await texts(f)).length).toBeGreaterThan(0);
    await f.host.stop();
  });

  test('which route a ferret reads follows its record: no pane launch is the ACP record, a committed one is Kiro’s own file', async () => {
    const f = await fixture({ route: 'acp' });
    // An ACP ferret: the runner's own record, its draft and its usage.
    expect((await f.harness.transcript.read(f.spec.ferret)).map(entry => entry.text)).toEqual(['say ok', 'ok']);
    expect(await f.harness.replyDraft?.(f.spec.ferret, AbortSignal.abort())).toEqual({ id: 'f1:1', text: 'wri' });
    expect(await f.harness.usage.turns(f.spec.ferret)).toHaveLength(1);
    // The same ferret id, now with a pane launch committed: Kiro's own conversation, no draft, no usage.
    const pane = await fixture({ route: 'tmux' });
    await launched(pane, 'start');
    plant(pane, 'sess_a', { session: info('sess_a', '2026-12-17T09:00:00.000Z'), messages: said('from the pane') });
    expect(await texts(pane)).toEqual(['from the pane']);
    expect(await pane.harness.transcript.find(pane.spec.ferret, 'r-from the pane')).toMatchObject({
      role: 'assistant',
    });
    expect(await pane.harness.replyDraft?.(pane.spec.ferret, AbortSignal.abort())).toBeUndefined();
    expect(await pane.harness.usage.turns(pane.spec.ferret)).toEqual([]);
    for await (const entry of pane.harness.transcript.follow(pane.spec.ferret, AbortSignal.abort()))
      throw new Error(entry.id);
    await f.host.stop();
    await pane.host.stop();
  });

  test('sessions saved under the old home layout are NOT carried: the launch prepares the kiro home and goes on (declared GAP)', async () => {
    const f = await fixture();
    const ferret = f.spec.ferret;
    f.host.putRoot(
      'agent-homes',
      `${ferret}/home/.kiro/sessions/aaaaaaaaaaaaaaaa/sess_recorded/messages.jsonl`,
      said('from the fallback home'),
    );
    f.host.putRoot('agent-homes', `${ferret}/sessions/aaaaaaaaaaaaaaaa/sess_honoured/messages.jsonl`, said('x'));
    await launched(f, 'start');
    expect(f.host.rootText('agent-homes', `${ferret}/kiro/sessions`)).toBeUndefined();
    expect(f.host.rootText('agent-homes', `${ferret}/kiro/session-copies`)).toBeUndefined();
    expect(f.host.rootText('agent-homes', `${ferret}/kiro/steering/AGENTS.md`)).toBeDefined();
    // The old folders are left exactly where they were.
    expect(
      f.host.rootText('agent-homes', `${ferret}/home/.kiro/sessions/aaaaaaaaaaaaaaaa/sess_recorded/messages.jsonl`),
    ).toContain('fallback');
    await f.host.stop();
  });
});

describe('the machine sign-in keeps both gates and both routes', () => {
  const ask = {
    ferret: sampleLaunchSpec().ferret,
    name: 'Fern',
    role: 'lead',
    harness: 'kiro',
    folder: '/work',
    by: 'owner',
  } as const;
  const whoami = (f: Awaited<ReturnType<typeof fixture>>) => f.calls.filter(call => call.args[0] === 'whoami');

  test('without the MCP half a host start is refused first, before kiro-cli is asked anything, and nothing runs on either route', async () => {
    for (const route of ['acp', 'tmux'] as const) {
      const f = await fixture({ signIn: 'host', route, noMcp: true });
      const answer = await f.probe.decide(ask);
      expect(answer.allow).toBe(false);
      expect(answer.reason).toContain('leave Simple mode');
      expect(whoami(f)).toEqual([]);
      await expect(f.harness.start(f.spec, f.runner, emptyChildEnvironment())).rejects.toThrow('enable the MCP plugin');
      await expect(f.harness.resume(f.spec, f.runner, emptyChildEnvironment(), 'sess_a')).rejects.toThrow(
        'enable the MCP plugin',
      );
      expect(f.runner.starts).toBe(0);
      expect(whoami(f)).toEqual([]);
      await f.host.stop();
    }
  });

  test('over ACP the machine sign-in runs `kiro-cli acp` with the host data folder, and a sign-in that ended refuses the launch', async () => {
    const f = await fixture({ signIn: 'host', route: 'acp' });
    const { run } = await launched(f, 'start');
    expect(run.command.at(-1)).toBe('acp');
    expect(run.command).toContain('XDG_DATA_HOME=/home/owner/.local/share');
    expect(run.command.some(part => part.startsWith('KIRO_HOME=') && part.endsWith('/kiro'))).toBe(true);
    // Taken out at the command itself, whatever a profile or a project sets.
    expect(run.command.join(' ')).toContain('-u KIRO_API_KEY');
    expect(run.command.join(' ')).not.toContain('KIRO_API_KEY=');
    expect(whoami(f)).toHaveLength(1);
    const out = await fixture({ signIn: 'host', route: 'acp', whoami: 'signed-out' });
    await expect(out.harness.start(out.spec, out.runner, emptyChildEnvironment())).rejects.toThrow(
      'not signed in on this computer',
    );
    expect(out.runner.starts).toBe(0);
    await f.host.stop();
    await out.host.stop();
  });

  test('over the pane a host start and resume both bind the transcript once the runner started, and use the host data folder', async () => {
    const f = await fixture({ signIn: 'host', noAcp: true });
    const started = await launched(f, 'start');
    const resumed = await launched(f, 'resume', 'sess_a');
    for (const { run } of [started, resumed]) {
      expect(run.command).toContain('XDG_DATA_HOME=/home/owner/.local/share');
      expect(run.command).toContain('--trust-all-tools');
    }
    expect(JSON.parse(f.host.rootText('agent-homes', `${f.spec.ferret}/launch.json`) ?? 'null')).toMatchObject({
      resume: 'sess_a',
      folder: '/work/project',
    });
    await f.host.stop();
  });
});
