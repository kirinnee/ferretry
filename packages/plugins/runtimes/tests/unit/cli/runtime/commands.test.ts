import { describe, it } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import should from 'should';
import { renderRuntime, renderRuntimeList } from '../../../../cli/lib/runtime/render.ts';
import { fakeWorld, machine, runtime, runVerb, stack } from '../fleet/account-fakes.ts';

const agent = runtime({
  name: 'claude-agent',
  credential: { id: 'claude-you', store: 'host', label: 'mine' },
  stack: stack({
    available: { available: false, reason: 'Some layers do not apply.' },
    skipped: [{ reference: 'settings/codex', sentence: 'settings/codex is for Codex.' }],
    partial: [{ reference: 'mcp/x', reason: 'no env' }],
    conflicts: [
      {
        harness: 'claude-code',
        field: 'settings',
        key: 'model',
        sentence: 'model: b overrides a',
        winner: 'b',
        overridden: ['a'],
      },
    ],
  }),
  modelSet: {
    source: 'model-set',
    name: 'heavy',
    models: [
      { id: 'opus', available: true },
      { id: 'mythos', available: false },
    ],
    declaredDefault: 'mythos',
    default: 'opus',
    note: 'The default moved to opus.',
  },
  fixedLayer: {
    agentPermissions: 'auto',
    entries: [{ key: '--permission-mode', value: 'auto' }],
    overridden: [
      { key: 'permissions.defaultMode', value: 'plan', from: 'default', sentence: 'plan from default is replaced.' },
    ],
  },
  launch: { available: false, reason: 'Sign in to launch' },
  sameAs: ['claude-agent-2'],
});

describe('runtime renderings', () => {
  it('should list runtimes with their login, profile and whether they launch', () => {
    const text = renderRuntimeList({ format: 'present', runtimes: [runtime(), agent] }, 'fz');
    should(text).match(
      /claude-default {2}Claude Code {2}— ready to launch\n {2}Login: claude-you \(needs sign in\) · Profile: default/,
    );
    should(text).match(/claude-agent {2}Claude Code {2}— Sign in to launch\n {2}Login: mine ·/);
  });

  it('should say a login that is a key needs a key, not a sign-in', () => {
    const glm = {
      ...runtime(),
      credential: { id: 'glm', store: 'environment' as const, status: 'needs_sign_in' as const },
    };
    const text = renderRuntimeList({ format: 'present', runtimes: [glm] }, 'fz');
    should(text).match(/Login: glm \(needs a key\) ·/);
  });

  it('should say how to get a first runtime', () => {
    should(renderRuntimeList({ format: 'none', runtimes: [] }, 'fz'))
      .match(/fz onboard/)
      .and.match(/fz runtime add/);
  });

  it('should show the stack, models and the fixed layer of an agent runtime', () => {
    const text = renderRuntime(agent);
    should(text).match(/Some layers do not apply\./);
    should(text).match(/Skipped: settings\/codex is for Codex\./);
    should(text).match(/Partly supported: mcp\/x — no env/);
    should(text).match(/Overrides: model: b overrides a/);
    should(text).match(/Models \(heavy\): opus, mythos \(not available on this login\)/);
    should(text)
      .match(/Starts with: opus/)
      .and.match(/The default moved to opus\./);
    should(text)
      .match(/--permission-mode = auto/)
      .and.match(/plan from default is replaced\./);
    should(text).match(/Same login and profile as: claude-agent-2/);
  });

  it('should say when no model can start, and when it uses the tool default', () => {
    const none = renderRuntime(
      runtime({
        modelSet: { source: 'model-set', name: 's', models: [{ id: 'x', available: false }], declaredDefault: 'x' },
      }),
    );
    should(none).match(/none of them is available on this login/);
    should(renderRuntime(runtime())).match(/Models: the Claude Code default/);
  });
});

describe('runtime verbs', () => {
  it('should list runtimes, as words or JSON', async () => {
    const world = fakeWorld({ gateway: { runtimes: () => ({ format: 'present', runtimes: [runtime()] }) } });
    await runVerb(world, 'runtime ls');
    await runVerb(world, 'runtime ls', [], { json: true });
    should(world.out.lines[0]?.text).match(/claude-default/);
    should(JSON.parse(world.out.lines[1]?.text as string).runtimes).have.length(1);
  });

  it('should add a runtime without asking', async () => {
    const world = fakeWorld();
    await runVerb(world, 'runtime add', ['claude-agent'], {
      login: 'claude-you',
      profile: 'default',
      'add-another': true,
    });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.put',
      name: 'claude-agent',
      credential: 'claude-you',
      profile: 'default',
      create: true,
      namedByOwner: true,
      addAnother: true,
    });
    should(world.prompt.questions).be.empty();

    const plain = fakeWorld();
    await runVerb(plain, 'runtime add', ['x'], { login: 'c', profile: 'p' });
    should(plain.gateway.called('stage')[0]?.args[0]).match({ create: true, namedByOwner: true });
  });

  it('should add a runtime of a tool the machine says signs in on the machine itself with no login, and only that tool', async () => {
    const tools = [
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      { harness: 'antigravity', label: 'Antigravity', installed: true, signIn: 'machine' as const },
    ];
    const world = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(world, 'runtime add', ['agy'], { harness: 'antigravity', profile: 'plain' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.put',
      name: 'agy',
      credential: 'antigravity',
      harness: 'antigravity',
      profile: 'plain',
      create: true,
      namedByOwner: true,
    });
    // Data-driven: a tool the machine does not mark still needs its login, whatever its name.
    const other = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await should(runVerb(other, 'runtime add', ['x'], { harness: 'claude-code', profile: 'p' })).be.rejectedWith(
      /--login/,
    );
    await should(runVerb(other, 'runtime add', ['x'], { harness: 'nope', profile: 'p' })).be.rejectedWith(
      /nope is not a tool this machine knows\. The tools are: claude-code, antigravity\./,
    );
    should(other.gateway.called('stage')).be.empty();
  });

  it('should take the login that is named, also for a tool that signs in on the machine itself', async () => {
    const tools = [{ harness: 'kiro', label: 'Kiro', installed: true, signIn: 'machine' as const }];
    const world = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(world, 'runtime add', ['work'], { harness: 'kiro', login: 'kiro-work', profile: 'plain' });
    should(world.gateway.called('stage')[0]?.args[0]).match({ credential: 'kiro-work', harness: 'kiro' });
  });

  it('should make a plain profile for a tool beyond Claude Code and Codex when none is named, and reuse it after', async () => {
    const tools = [
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      { harness: 'antigravity', label: 'Google Antigravity', installed: true, signIn: 'machine' as const },
      { harness: 'copilot', label: 'GitHub Copilot', installed: true },
    ];
    const world = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(world, 'runtime add', ['agy'], { harness: 'Google Antigravity' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.put',
      name: 'agy',
      credential: 'antigravity',
      harness: 'antigravity',
      profile: 'antigravity',
      createPlainProfile: true,
      create: true,
      namedByOwner: true,
    });
    const login = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(login, 'runtime add', ['cop'], { harness: 'copilot', login: 'tok' });
    should(login.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.put',
      name: 'cop',
      credential: 'tok',
      harness: 'copilot',
      profile: 'copilot',
      createPlainProfile: true,
      create: true,
      namedByOwner: true,
    });
    const again = fakeWorld({
      gateway: {
        machine: () => machine({ tools }),
        profiles: () => ({
          format: 'present',
          profiles: [{ name: 'copilot', layers: [], usedBy: [], baseFor: [] } as never],
        }),
      },
    });
    await runVerb(again, 'runtime add', ['cop2'], { harness: 'copilot', login: 'tok', 'add-another': true });
    should(again.gateway.called('stage')[0]?.args[0]).not.have.property('createPlainProfile');
    // A tool signed in with a login and no login named says so, naming the tool in words.
    await should(runVerb(world, 'runtime add', ['x'], { harness: 'copilot' })).be.rejectedWith(
      /GitHub Copilot signs in with a login, not on this machine itself: say which one with --login <id>\./,
    );
  });

  it('should make a dsh runtime on a DeepSeek login when --harness dsh is named, with a plain profile of its own', async () => {
    // A DeepSeek login is spent by Claude Code, Codex, OpenCode AND dsh, so the tool is named; nothing else is asked.
    const tools = [
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      { harness: 'dsh', label: 'DeepSeek dsh', installed: false },
    ];
    const world = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(world, 'runtime add', ['ds'], { harness: 'dsh', login: 'deepseek' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.put',
      name: 'ds',
      credential: 'deepseek',
      harness: 'dsh',
      profile: 'dsh',
      createPlainProfile: true,
      create: true,
      namedByOwner: true,
    });
    // By its name in words too.
    const named = fakeWorld({ gateway: { machine: () => machine({ tools }) } });
    await runVerb(named, 'runtime add', ['ds2'], { harness: 'DeepSeek dsh', login: 'deepseek' });
    should(named.gateway.called('stage')[0]?.args[0]).containEql({ harness: 'dsh', credential: 'deepseek' });
    // A dsh runtime with no login says which one it needs.
    await should(runVerb(world, 'runtime add', ['x'], { harness: 'dsh' })).be.rejectedWith(
      /DeepSeek dsh signs in with a login, not on this machine itself: say which one with --login <id>\./,
    );
  });

  it('should refuse an add that does not say which login and profile', async () => {
    const world = fakeWorld();
    await should(runVerb(world, 'runtime add', ['x'], { profile: 'p' })).be.rejectedWith(/--login/);
    await should(runVerb(world, 'runtime add', ['x'], { login: 'c' })).be.rejectedWith(/--profile/);
    await should(runVerb(world, 'runtime add', [], { login: 'c', profile: 'p' })).be.rejectedWith(/Say which runtime/);
    should(world.gateway.called('stage')).be.empty();
  });

  it('should show one runtime, or refuse a name it does not have', async () => {
    const world = fakeWorld({ gateway: { runtimes: () => ({ format: 'present', runtimes: [runtime()] }) } });
    await runVerb(world, 'runtime show', ['claude-default']);
    await runVerb(world, 'runtime show', ['claude-default'], { json: true });
    should(world.out.lines[0]?.text).match(/^claude-default {2}Claude Code/);
    should(JSON.parse(world.out.lines[1]?.text as string).name).equal('claude-default');
    await should(runVerb(world, 'runtime show', ['nope'])).be.rejectedWith(/fz runtime ls/);
  });

  it('should answer a launch file by its exit code, and say one sentence only when nothing is started', async () => {
    for (const [answer, code] of [
      [{ outcome: 'settled' }, 0],
      [{ outcome: 'changed' }, 3],
      [{ outcome: 'refused', reason: 'Another window is open.' }, 4],
    ] as const) {
      const world = fakeWorld({ gateway: { settle: () => answer } });
      await runVerb(world, 'runtime settle', ['work'], { pid: '4711' });
      should(world.gateway.called('settle')).eql([{ method: 'settle', args: ['work', 4711] }]);
      should(world.out.exitCode).equal(code);
      should(world.out.lines).eql(
        answer.outcome === 'refused' ? [{ channel: 'error', text: 'Another window is open.' }] : [],
      );
    }
    for (const pid of [undefined, '0', '1', 'x', '2.5'])
      await should(
        runVerb(fakeWorld({}), 'runtime settle', ['work'], pid === undefined ? {} : { pid }),
      ).be.rejectedWith(/say its --pid/u);
  });

  it('should change only what was named, after a yes', async () => {
    const world = fakeWorld({
      answers: ['y', 'y'],
      gateway: { runtimes: () => ({ format: 'present', runtimes: [runtime()] }) },
    });
    await runVerb(world, 'runtime set', ['claude-default'], { login: 'c2' });
    await runVerb(world, 'runtime set', ['claude-default'], { login: 'c2', profile: 'p2' });
    should(world.gateway.called('stage').map(call => call.args[0])).eql([
      { kind: 'runtime.put', name: 'claude-default', credential: 'c2', profile: 'default', create: false },
      { kind: 'runtime.put', name: 'claude-default', credential: 'c2', profile: 'p2', create: false },
    ]);
    await should(runVerb(world, 'runtime set', ['claude-default'])).be.rejectedWith(/Say what to change/);
  });

  it('should remove a runtime under --yes', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime rm', ['old'], { yes: true });
    should(world.gateway.called('stage')[0]?.args[0]).eql({ kind: 'runtime.remove', name: 'old' });
    should(world.gateway.called('apply')).have.length(1);
  });

  it('should read -y as --yes', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime rm', ['old'], { y: true });
    should(world.gateway.called('apply')).have.length(1);
  });

  it('should rename a runtime under --yes, and stop at a dry run', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime rename', ['old', 'new'], { yes: true });
    should(world.gateway.called('stage')[0]?.args[0]).eql({ kind: 'runtime.rename', name: 'old', to: 'new' });
    should(world.gateway.called('apply')).have.length(1);

    const dry = fakeWorld({ interactive: false });
    await runVerb(dry, 'runtime rename', ['old', 'new'], { 'dry-run': true });
    should(dry.gateway.called('stage')).have.length(1);
    should(dry.gateway.called('apply')).have.length(0);
  });

  it('should ask before renaming, and change nothing off a terminal without --yes', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime rename', ['old', 'new']);
    should(world.gateway.called('apply')).have.length(0);
    should(world.out.exitCode).equal(1);
    should(world.out.text('error')).match(/Re-run with --yes/);
  });
});

describe('runtime disable and enable', () => {
  const known = { gateway: { runtimes: () => ({ format: 'present' as const, runtimes: [runtime()] }) } };

  it('should switch a runtime off with a reason and a date, without asking', async () => {
    const world = fakeWorld(known);
    await runVerb(world, 'runtime disable', ['claude-default'], { until: '2026-11-01', reason: 'spend limit' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'runtime.disable',
      name: 'claude-default',
      reason: 'spend limit',
      until: '2026-11-01T00:00:00.000Z',
    });
    should(world.prompt.questions).be.empty();
  });

  it('should switch it off for good when no end is given', async () => {
    const world = fakeWorld(known);
    await runVerb(world, 'runtime disable', ['claude-default']);
    should(world.gateway.called('stage')[0]?.args[0]).eql({ kind: 'runtime.disable', name: 'claude-default' });
  });

  it('should switch it back on', async () => {
    const world = fakeWorld(known);
    await runVerb(world, 'runtime enable', ['claude-default']);
    should(world.gateway.called('stage')[0]?.args[0]).eql({ kind: 'runtime.enable', name: 'claude-default' });
    should(world.prompt.questions).be.empty();
  });

  it('should refuse a runtime it does not have, and an end already passed', async () => {
    const world = fakeWorld(known);
    await should(runVerb(world, 'runtime disable', ['nope'])).be.rejectedWith(/fz runtime ls/);
    await should(runVerb(world, 'runtime enable', ['nope'])).be.rejectedWith(/fz runtime ls/);
    await should(runVerb(world, 'runtime disable', ['claude-default'], { until: '2020-01-01' })).be.rejectedWith(
      /already passed/,
    );
    should(world.gateway.called('stage')).be.empty();
  });
});

describe('runtime renderings of a switched-off runtime', () => {
  const off = runtime({
    launch: { available: false, reason: 'runtime "claude-default" is disabled.' },
    disabled: {
      reason: 'spend limit',
      until: instantFromEpochMs(Date.parse('2026-11-01T00:00:00.000Z')),
      source: 'login',
    },
  });

  it('should say it is disabled, why and until when, in the list and on the page', () => {
    should(renderRuntimeList({ format: 'present', runtimes: [off] }, 'fz')).match(
      /claude-default {2}Claude Code {2}— disabled \(spend limit\) until 2026-11-01\n/,
    );
    should(renderRuntime(off)).match(/Switch: disabled \(spend limit\) until 2026-11-01 \(on its login\)/);
  });
});

describe('how a runtime page says its replies are talked to', () => {
  const choice = (
    asked: 'default' | 'typed' | 'protocol',
    resolved: 'typed' | 'protocol',
    why?: string,
  ): ReturnType<typeof runtime> =>
    runtime({
      channel: {
        asked,
        resolved,
        ...(why === undefined ? {} : { why }),
        replies: { control: 'choice', protocol: 'app-server', defaultsTo: 'protocol', liveRepliesOn: true },
      },
    });

  it('should say Live or Normal, and whether that is the default or was set', () => {
    should(renderRuntime(choice('default', 'protocol'))).match(/Replies: Live \(default\)\n/);
    should(renderRuntime(choice('typed', 'typed'))).match(/Replies: Normal \(set to typed\)\n/);
  });

  it('should say the condition, never "Live (default)", when the default holds only sometimes (Kiro)', () => {
    const kiro = runtime({
      channel: {
        asked: 'default',
        resolved: 'protocol',
        replies: {
          control: 'choice',
          protocol: 'acp',
          defaultsTo: 'protocol',
          liveRepliesOn: true,
          defaultCondition:
            'Kiro starts Live by default only when its workspace is trusted (trustWorkspace); otherwise it stays Normal.',
        },
      },
    });
    const text = renderRuntime(kiro);
    should(text).match(/Replies: default — Kiro starts Live by default only when its workspace is trusted/);
    should(text).not.match(/Live \(default\)/);
  });

  it('should say why when what was set is not what runs', () => {
    should(renderRuntime(choice('protocol', 'typed', 'It cannot stream.'))).match(
      /Replies: Normal \(set to protocol\) — It cannot stream\.\n/,
    );
  });

  it('should print the one plain line for a harness with nothing to switch, and nothing for a daemon that did not say', () => {
    const line = 'Claude Code shows live text from its screen; there is no protocol to switch.';
    should(
      renderRuntime(runtime({ channel: { asked: 'default', resolved: 'typed', replies: { control: 'line', line } } })),
    ).match(/Replies: Claude Code shows live text from its screen; there is no protocol to switch\.\n/);
    should(renderRuntime(runtime())).not.match(/Replies:/);
  });
});

describe('the name the owner gave a runtime', () => {
  const named = runtime({ name: 'glm-work', label: 'GLM work' });

  it('should show the name with the stored name beside it, in the list and on the page', () => {
    should(renderRuntimeList({ format: 'present', runtimes: [named, runtime()] }, 'fz')).match(
      /^GLM work \(glm-work\) {2}Claude Code {2}— ready to launch\n[^\n]*\nclaude-default {2}Claude Code/,
    );
    should(renderRuntime(named)).match(/^GLM work \(glm-work\) {2}Claude Code\n/);
  });

  it('should find a runtime by its name, ignoring case, for show and set', async () => {
    const world = fakeWorld({
      answers: ['y'],
      gateway: { runtimes: () => ({ format: 'present', runtimes: [named] }) },
    });
    await runVerb(world, 'runtime show', ['glm WORK'], { json: true });
    should(JSON.parse(world.out.lines[0]?.text as string).name).equal('glm-work');
  });

  it('should change the runtime under its stored name when it was called by the one its owner gave it', async () => {
    const world = fakeWorld({ gateway: { runtimes: () => ({ format: 'present', runtimes: [named] }) } });
    await runVerb(world, 'runtime set', ['GLM work'], { channel: 'typed' });
    await runVerb(world, 'runtime disable', ['GLM work'], {});
    await runVerb(world, 'runtime enable', ['GLM work'], {});
    should(world.gateway.called('stage').map(call => (call.args[0] as { name: string }).name)).eql([
      'glm-work',
      'glm-work',
      'glm-work',
    ]);
  });

  it('should add with a name, and name one later, asking nothing', async () => {
    const world = fakeWorld({ gateway: { runtimes: () => ({ format: 'present', runtimes: [runtime()] }) } });
    await runVerb(world, 'runtime add', ['x'], { login: 'c', profile: 'p', label: 'My name', model: 'glm-5.3' });
    await runVerb(world, 'runtime set', ['claude-default'], { label: 'Renamed' });
    should(world.gateway.called('stage').map(call => call.args[0])).eql([
      {
        kind: 'runtime.put',
        name: 'x',
        credential: 'c',
        profile: 'p',
        create: true,
        namedByOwner: true,
        label: 'My name',
        model: 'glm-5.3',
      },
      { kind: 'runtime.label', name: 'claude-default', label: 'Renamed' },
    ]);
    should(world.prompt.questions).be.empty();
  });
});
