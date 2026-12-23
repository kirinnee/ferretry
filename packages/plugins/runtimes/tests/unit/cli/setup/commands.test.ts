import { describe, it } from 'bun:test';
import should from 'should';
import { renderHarnessScan, renderScan } from '../../../../cli/lib/setup/commands.ts';
import manifest from '../../../../manifest.ts';
import { authorityOf, fakeWorld, machine, runVerb, scan } from '../fleet/account-fakes.ts';

const bothInstalled = () =>
  scan({
    tools: [
      { harness: 'claude-code', label: 'Claude Code', installed: true },
      { harness: 'codex', label: 'Codex', installed: true },
    ],
    harnesses: [
      { ...scan().harnesses[0], harness: 'claude-code' } as never,
      { ...scan().harnesses[1], harness: 'codex', installed: true } as never,
    ],
    runtimes: [
      { harness: 'claude-code', name: 'claude-default', profile: 'default' },
      { harness: 'codex', name: 'codex-default', profile: 'default' },
    ],
  });

describe('renderHarnessScan', () => {
  it('should say what was found, by name only', () => {
    const text = renderHarnessScan({
      harness: 'claude-code',
      installed: true,
      account: { state: 'refresh-due', reason: 'expires soon' },
      instructions: { name: 'main', source: '~/.claude/CLAUDE.md', bytes: 10 },
      settings: { source: '~/.claude/settings.json', count: 4, hooks: 1 },
      mcpServers: ['github'],
      skills: ['pr-review'],
      secretKeys: ['env.ANTHROPIC_API_KEY'],
      missingCommands: ['uvx'],
      problems: ['settings.json has a comment'],
    });
    should(text).match(/Your login: signed in \(expires soon\)/);
    should(text)
      .match(/Instructions: ~\/\.claude\/CLAUDE\.md/)
      .and.match(/4 setting\(s\), 1 hook\(s\)/);
    should(text)
      .match(/MCP servers: github/)
      .and.match(/Skills: 1 found \(an import would take: pr-review\)/);
    should(text).match(/never copied as text: env\.ANTHROPIC_API_KEY/);
    should(text)
      .match(/Command not found on this machine: uvx/)
      .and.match(/Problem: settings\.json has a comment/);
    should(renderHarnessScan(scan().harnesses[0] as never)).match(/signed in as you@example\.com/);
    should(renderHarnessScan(scan().harnesses[1] as never))
      .match(/Your login: not signed in/)
      .and.not.match(/Instructions|Settings:/);
  });
});

describe('renderHarnessScan skills line', () => {
  const base = scan().harnesses[0] as never as Parameters<typeof renderHarnessScan>[0];
  const refusal = (item: string) =>
    `Skill "${item}" at /home/x/.claude/skills/${item} could not be read (a link: it leads to nothing).`;

  it('should count the skills that were refused, and never say a found skill was synced', () => {
    const text = renderHarnessScan({ ...base, skills: ['plain'], problems: [refusal('a'), refusal('b')] });
    should(text).match(/Skills: 1 found \(an import would take: plain\); 2 refused \(see the Problem lines below\)/);
  });

  it('should say none found when every skill was refused, and just none when there are none', () => {
    should(renderHarnessScan({ ...base, skills: [], problems: [refusal('a')] })).match(/Skills: none found; 1 refused/);
    should(renderHarnessScan({ ...base, skills: [], problems: [] })).match(/Skills: none$/mu);
  });
});

describe('runtime scan', () => {
  it('should name the machine install verb of this binary beside the command for a missing tool', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime scan', []);
    should(world.out.text('report')).match(/, or: fz machine install codex\b/);
  });
});

describe('runtime add and link help', () => {
  const helpOf = (name: string): string => {
    const found = manifest.actions.cli.find(candidate => candidate.verb === name);
    if (found === undefined) throw new Error(`no verb ${name}`);
    return JSON.stringify([found.summary, found.args, found.options]);
  };

  it('should name no harness: the tools come from runtime scan, not from this text', () => {
    for (const name of ['runtime add', 'runtime link']) {
      should(helpOf(name)).not.match(/claude|codex/iu);
    }
  });
});

describe('renderScan', () => {
  it('should show each tool found, the one that is missing, and the runtime an import would make', () => {
    const text = renderScan(scan(), 'fz');
    should(text).match(/^Claude Code\n {2}Your login: signed in as you@example\.com/);
    should(text).match(
      /Codex is not installed; install it with: npm i -g @openai\/codex, or: fz machine install codex/,
    );
    should(text).match(/An import would create:\n {2}claude-default {2}\(Claude Code, profile default\)/);
    should(text).not.match(/not possible/);
  });

  it('should hand over the manual command when no package manager is there', () => {
    const text = renderScan(
      scan({
        tools: [
          {
            harness: 'codex',
            label: 'Codex',
            installed: false,
            install: {
              kind: 'no-package-manager',
              reason: 'No package manager was found.',
              manualCommand: 'npm i -g x',
            },
          },
        ],
        harnesses: [],
        runtimes: [],
      }),
      'fz',
    );
    should(text).equal('Codex is not installed; No package manager was found. Install it by hand with: npm i -g x');
  });

  it('should end a reason that has no full stop before it hands over the manual command', () => {
    const text = renderScan(
      scan({
        tools: [
          {
            harness: 'codex',
            label: 'Codex',
            installed: false,
            install: { kind: 'no-package-manager', reason: 'install npm first', manualCommand: 'codex' },
          },
        ],
        harnesses: [],
        runtimes: [],
      }),
      'fz',
    );
    should(text).equal('Codex is not installed; install npm first. Install it by hand with: codex');
  });

  it('should say a tool with no known install step once, with no command to type', () => {
    const text = renderScan(
      scan({
        tools: [
          {
            harness: 'antigravity',
            label: 'Antigravity',
            installed: false,
            install: {
              kind: 'no-package-manager',
              reason: 'Ferretry has no install step for Antigravity: install its CLI so `agy` is on PATH.',
            },
          },
        ],
        harnesses: [],
        runtimes: [],
      }),
      'fz',
    );
    should(text).equal(
      'Antigravity is not installed. Ferretry has no install step for Antigravity: install its CLI so `agy` is on PATH.',
    );
  });

  it('should say what changed since the last import, what is a duplicate, and why an import is not possible', () => {
    const text = renderScan(
      scan({
        updates: [{ reference: 'mcp/github', sources: ['~/.claude.json'] }],
        duplicates: [{ harness: 'claude-code', existing: 'mine', suggested: 'mine-2' }],
        notes: [{ harness: 'claude-code', text: 'CLAUDE.md and AGENTS.md match.' }],
        importing: { available: false, reason: 'Account changes are switched off.' },
      }),
      'fz',
    );
    should(text)
      .match(/mine already uses that Claude Code login and profile, so no new runtime would be added\./)
      .and.match(/mcp\/github changed in ~\/\.claude\.json since the last import\./)
      .and.match(/Claude Code: CLAUDE\.md and AGENTS\.md match\./)
      .and.match(/An import is not possible now: Account changes are switched off\./);
  });
});

describe('runtime scan', () => {
  it('should print the scan as words, or as JSON, and change nothing', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime scan');
    await runVerb(world, 'runtime scan', [], { json: true });
    should(world.out.lines[0]?.text).match(/^Claude Code/);
    should(JSON.parse(world.out.lines[1]?.text as string).machine).equal('studio');
    should(world.gateway.called('stage')).be.empty();
  });
});

describe('runtime link', () => {
  it('should import one tool with no questions, under the suggested name', async () => {
    const world = fakeWorld({ interactive: false });
    await runVerb(world, 'runtime link', ['claude']);
    should(world.prompt.questions).be.empty();
    should(world.gateway.called('stage')[0]?.args[0]).eql({ kind: 'setup.import', include: ['claude-code'] });
    should(world.out.text('report')).match(/fz runtime ls/);
  });

  it('should take --name for the runtime it creates', async () => {
    const world = fakeWorld({ interactive: false, gateway: { scan: bothInstalled } });
    await runVerb(world, 'runtime link', ['Codex'], { name: 'codex-smoke' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'setup.import',
      include: ['codex'],
      names: { codex: 'codex-smoke' },
    });
  });

  it('should take --only skills into the change, and refuse any other part', async () => {
    const present = () => ({ gateway: { scan: () => ({ ...bothInstalled(), format: 'present' as const }) } });
    const world = fakeWorld({ interactive: false, ...present() });
    await runVerb(world, 'runtime link', ['claude'], { only: 'skills' });
    should(world.gateway.called('stage')[0]?.args[0]).eql({
      kind: 'setup.import',
      include: ['claude-code'],
      only: 'skills',
    });
    const refused = fakeWorld({ interactive: false, ...present() });
    await should(runVerb(refused, 'runtime link', ['claude'], { only: 'settings' })).be.rejectedWith(
      /--only takes `skills`/,
    );
  });

  it('should name the sign-in that a login which is not signed in still needs', async () => {
    const world = fakeWorld({
      interactive: false,
      gateway: { scan: () => ({ ...bothInstalled(), format: 'present' }) },
    });
    await runVerb(world, 'runtime link', ['codex']);
    should(world.out.text('report')).match(
      /Codex is not signed in yet: find its login with `fz login ls`, then run `fz login signin <login>` before you launch\./,
    );
  });

  for (const [now, line] of [
    ['signed-in', undefined],
    ['unknown', 'Ferretry cannot tell yet whether Codex is signed in: `fz login ls` says it.'],
    ['no answer', 'Ferretry cannot tell yet whether Codex is signed in: `fz login ls` says it.'],
  ] as const) {
    it(`should look again after the link, when the login it did not know is ${now}`, async () => {
      let looks = 0;
      const world = fakeWorld({
        interactive: false,
        gateway: {
          scan: () => {
            looks += 1;
            if (looks > 1 && now === 'no answer') throw new Error('the daemon is busy');
            const found = bothInstalled();
            const state = looks > 1 ? now : 'unknown';
            return {
              ...found,
              harnesses: found.harnesses.map(one => ({ ...one, account: { state } }) as never),
            };
          },
        },
      });
      await runVerb(world, 'runtime link', ['codex']);

      should(world.out.text('report')).not.match(/not signed in/u);
      should(world.out.text('report').includes(line ?? 'cannot tell yet')).equal(line !== undefined);
    });
  }

  it('should refuse a tool that is not installed, naming how to get it, and stage nothing', async () => {
    const world = fakeWorld({ interactive: false });
    await should(runVerb(world, 'runtime link', ['codex'])).be.rejectedWith(
      'Codex is not installed on studio. Install it with `fz machine install codex`, then link it.',
    );
    should(world.gateway.called('stage')).be.empty();
  });

  it('should refuse a tool it does not know, and one that was not named', async () => {
    await should(runVerb(fakeWorld(), 'runtime link', ['gemini'])).be.rejectedWith(/use claude or codex/);
    await should(runVerb(fakeWorld(), 'runtime link')).be.rejectedWith(/Say which tool/);
  });

  it('should refuse when the machine takes no import yet, with the reason', async () => {
    const world = fakeWorld({
      gateway: { scan: () => scan({ importing: { available: false, reason: 'Account changes are switched off.' } }) },
    });
    await should(runVerb(world, 'runtime link', ['claude'])).be.rejectedWith('Account changes are switched off.');
  });

  it('should say when the login and profile already have a runtime', async () => {
    const world = fakeWorld({
      interactive: false,
      gateway: {
        scan: () => scan({ duplicates: [{ harness: 'claude-code', existing: 'mine', suggested: 'mine-2' }] }),
      },
    });
    await runVerb(world, 'runtime link', ['claude'], { json: true });
    should(world.out.text('report'))
      .match(/mine already uses that Claude Code login and profile, so no new runtime is added\./)
      .and.not.match(/fz runtime ls/);
  });

  it('should refuse a caller that needs a passkey confirmation before it scans or stages anything', async () => {
    const world = fakeWorld({
      gateway: {
        machine: () => machine({ authority: authorityOf({ mayApply: false, applyRefusal: 'step-up-required' }) }),
      },
    });
    await should(runVerb(world, 'runtime link', ['claude'])).be.rejectedWith(/passkey confirmation/);
    should(world.gateway.called('scan')).be.empty();
    should(world.gateway.called('stage')).be.empty();
  });
});
