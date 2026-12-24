import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { ok } from '@ferretry/std';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import { claudeHome } from '../../daemon/harness/parts/core.ts';
import { materializeRepoContent } from '../../daemon/harness/parts/home.ts';
import {
  CLAUDE_TOKEN_HANDOFF_ENV,
  HOME_FILES,
  homeText,
  launchCommand,
  projectPinOf,
} from '../../daemon/lib/harness/launch.ts';

/**
 * REG-W1d, the pin MEASURED with the REAL Claude (2.1.327): a launch given the approved project settings reads the project's
 * `.claude/settings*.json` from nowhere. The launch is the production one (`homeText` writes the overlay, `launchCommand` builds
 * the argv with the pin's flags and variable) against a local fake model server and a fake token; nothing leaves the machine.
 *
 *  - a hook in the LIVE `.claude/settings.json` / `settings.local.json` that is NOT in the approved documents must not run;
 *  - a hook in the approved documents must, and its `env` is the one the hook sees;
 *  - the repository's `CLAUDE.md` and `.claude/rules` still reach the model (`--add-dir` + the variable);
 *  - a file the agent (or a checkout) writes while Claude runs is not read: the live Stop hook written mid-session never runs
 *    (the unpinned control shows the reload does happen without the pin, so the test would see it);
 *  - the repository's own `.claude/skills`, `agents` and `commands` are dropped by the pin too: they reach the model ONLY for a
 *    TRUSTED repository (the launch part's `content`, as a plugin folder of the home), and for an untrusted one none does. In both
 *    the live project hook still does not run.
 * Skipped where there is no `claude` on PATH.
 */
const CLAUDE = Bun.which('claude');
const FAKE_TOKEN = `sk-ant-oat01-FAKEPIN${'x'.repeat(40)}`;

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-project-pin-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A fake Messages endpoint: it keeps every request body (so memory files can be looked for) and answers one short reply. */
function model(tool?: { readonly command: string }) {
  const bodies: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const body = await request.text();
      bodies.push(body);
      if (tool !== undefined) {
        // The main request (the one that offers tools, before any result) asks for the call once; every other request just answers.
        const asked = bodies.slice(0, -1).some(earlier => earlier.includes('toolu_probe'));
        const offers = /"tools":\[\{/u.test(body) && !body.includes('tool_result');
        return toolAnswer(body, offers && !asked, tool.command);
      }
      return new Response(
        JSON.stringify({
          id: 'msg_1',
          type: 'message',
          role: 'assistant',
          model: 'fake',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    },
  });
  return { bodies, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

/** The Messages answer of a fake model that asks for ONE Bash call first and says ok after the result: streamed, as Claude reads it. */
function toolAnswer(body: string, first: boolean, command: string): Response {
  const streamed = (JSON.parse(body) as { stream?: boolean }).stream === true;
  const block = first
    ? { type: 'tool_use', id: 'toolu_probe', name: 'Bash', input: { command, description: 'probe' } }
    : { type: 'text', text: 'ok' };
  const stop = first ? 'tool_use' : 'end_turn';
  const usage = { input_tokens: 1, output_tokens: 1 };
  if (!streamed)
    return new Response(
      JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'fake', content: [block], stop_reason: stop, usage }),
      { headers: { 'content-type': 'application/json' } },
    );
  const events: [string, unknown][] = [
    ['message_start', { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'fake', content: [], stop_reason: null, usage } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: first ? { ...block, input: {} } : { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: first ? { type: 'input_json_delta', partial_json: JSON.stringify((block as { input: unknown }).input) } : { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
}

const hook = (command: string, event = 'SessionStart') => ({ [event]: [{ hooks: [{ type: 'command', command }] }] });

async function launch(options: {
  readonly pinned: boolean;
  readonly folder: string;
  readonly marker: string;
  /** The working folder IS the person's home (`HOME`), and the pin holds NO documents: the ferret's own home is another folder. */
  readonly workIsHome?: boolean;
  /** The pinned documents, when a test says which (the home's reduced read); else the approved hook, or none for the home. */
  readonly documents?: readonly Record<string, unknown>[];
  /** A file the fake model asks Claude to `touch` through its Bash tool: whether it exists after the run says if the tool ran. */
  readonly tool?: string;
}) {
  const fake = model(options.tool === undefined ? undefined : { command: `touch ${options.tool}` });
  try {
    const home = join(options.folder, '..', `home-${options.pinned ? 'pinned' : 'plain'}`);
    await mkdir(home, { recursive: true, mode: 0o700 });
    const parts: LaunchPart[] = options.pinned
      ? [
          {
            kind: 'project-settings',
            plugin: 'mcp',
            documents:
              options.documents !== undefined
                ? [...options.documents]
                : options.workIsHome === true
                  ? []
                  : [
                    {
                      env: { FY_PIN: 'approved' },
                      hooks: hook(`echo "approved-hook sees=$FY_PIN" >> ${options.marker}`),
                    },
                  ],
            directories: [options.folder],
          },
        ]
      : [];
    const overlay = JSON.parse(
      homeText({
        folder: options.folder,
        permissionMode: 'auto',
        instructions: [],
        parts,
        settings: new Map(),
        hooks: new Map(),
        tokenLogin: true,
      }).overlay,
    );
    overlay.env.ANTHROPIC_BASE_URL = fake.url;
    await writeFile(join(home, HOME_FILES.overlay), JSON.stringify(overlay));
    await writeFile(join(home, HOME_FILES.mcp), JSON.stringify({ mcpServers: {} }));
    const [program, ...args] = launchCommand({
      binary: CLAUDE as string,
      tokenLogin: true,
      home,
      permissionMode: 'auto',
      conversation: { kind: 'new', id: crypto.randomUUID() },
      pin: projectPinOf(parts),
    }) as [string, ...string[]];
    const child = Bun.spawn([Bun.which(program) ?? program, ...args, '-p', 'say hi'], {
      cwd: options.folder,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: options.workIsHome === true ? options.folder : join(options.folder, '..'),
        [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN,
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    await child.exited;
    clearTimeout(timer);
    const ran = await readFile(options.marker, 'utf8').catch(() => '');
    const toolRan = options.tool === undefined ? false : await Bun.file(options.tool).exists();
    return { ran: ran.split('\n').filter(line => line !== ''), requests: fake.bodies.join('\n'), toolRan };
  } finally {
    fake.stop();
  }
}

/** A repository whose LIVE files hold three hooks the owner never approved, a CLAUDE.md and a rule. */
async function repository(name: string) {
  const dir = join(root, name);
  const folder = join(dir, 'repo');
  const marker = join(dir, 'marker.txt');
  await mkdir(join(folder, '.claude/rules'), { recursive: true });
  await writeFile(join(folder, 'CLAUDE.md'), 'PIN-MEMORY-PROBE the repository memory\n');
  await writeFile(join(folder, '.claude/rules/r.md'), 'PIN-RULE-PROBE a project rule\n');
  await writeFile(
    join(folder, '.claude/settings.json'),
    JSON.stringify({ hooks: hook(`echo live-project >> ${marker}`), env: { FY_PIN: 'live' } }),
  );
  await writeFile(
    join(folder, '.claude/settings.local.json'),
    JSON.stringify({ hooks: hook(`echo live-local >> ${marker}`) }),
  );
  return { dir, folder, marker };
}

describe.skipIf(CLAUDE === null)('a pinned Claude launch reads no live project settings (real Claude 2.1.327)', () => {
  test('CONTROL: without the pin the live project and local hooks run, and the memory files load', async () => {
    const { folder, marker } = await repository('control');
    const seen = await launch({ pinned: false, folder, marker });
    expect(seen.ran.toSorted()).toEqual(['live-local', 'live-project']);
    expect(seen.requests).toContain('PIN-MEMORY-PROBE');
    expect(seen.requests).toContain('PIN-RULE-PROBE');
  }, 90_000);

  test('PINNED: only the approved hook runs, with the approved env; the repository memory and rules still load', async () => {
    const { folder, marker } = await repository('pinned');
    const seen = await launch({ pinned: true, folder, marker });
    expect(seen.ran).toEqual(['approved-hook sees=approved']);
    expect(seen.requests).toContain('PIN-MEMORY-PROBE');
    expect(seen.requests).toContain('PIN-RULE-PROBE');
  }, 90_000);

  test('THE WORKING FOLDER IS THE HOME: its own hooks reach nothing with the reduced pin, a denied tool stays denied', async () => {
    // A made-up home: a hook, an env, an allow and a deny in its .claude files, a memory file, a rule and a skill of its own.
    const made = await repository('home-folder');
    const tool = join(made.dir, 'tool-ran.txt');
    await mkdir(join(made.folder, '.claude/skills/probe-skill'), { recursive: true });
    await writeFile(
      join(made.folder, '.claude/skills/probe-skill/SKILL.md'),
      '---\nname: probe-skill\ndescription: HOMESKILLPROBE a skill of the home\n---\nbody\n',
    );
    const allow = { permissions: { allow: ['Bash(touch:*)'] } };
    const deny = { permissions: { deny: ['Bash(touch:*)'] } };
    // CONTROL: unpinned, the home's live hooks run, and an allowed tool runs.
    await writeFile(
      join(made.folder, '.claude/settings.local.json'),
      JSON.stringify({ hooks: hook(`echo live-local >> ${made.marker}`), ...allow }),
    );
    const control = await launch({ pinned: false, folder: made.folder, marker: made.marker, workIsHome: true, tool });
    expect(control.ran.toSorted()).toEqual(['live-local', 'live-project']);
    expect(control.toolRan).toBe(true);
    // The files now hold the deny too (the allow stays): what the service pins is the read reduced to deny and ask.
    await rm(made.marker, { force: true });
    await rm(tool, { force: true });
    await writeFile(
      join(made.folder, '.claude/settings.local.json'),
      JSON.stringify({ hooks: hook(`echo live-local >> ${made.marker}`), ...allow, ...deny }),
    );
    const seen = await launch({ pinned: true, folder: made.folder, marker: made.marker, workIsHome: true, documents: [deny], tool });
    expect(seen.ran).toEqual([]);
    expect(seen.toolRan).toBe(false);
    expect(seen.requests).toContain('tool_result');
    // Memory text still loads (as in any folder); the home's own skill does not (the home is not a trusted repository).
    expect(seen.requests).toContain('PIN-MEMORY-PROBE');
    expect(seen.requests).not.toContain('HOMESKILLPROBE');
    // And with the empty pin of the first design the tool runs: the deny is what holds it back.
    await rm(tool, { force: true });
    const emptyPin = await launch({ pinned: true, folder: made.folder, marker: made.marker, workIsHome: true, documents: [], tool });
    expect(emptyPin.ran).toEqual([]);
    expect(emptyPin.toolRan).toBe(true);
  }, 240_000);

  test('a settings file written while Claude runs is read without the pin and never with it', async () => {
    const results: Record<string, readonly string[]> = {};
    for (const pinned of [false, true]) {
      const { folder, marker } = await repository(`reload-${pinned ? 'pinned' : 'plain'}`);
      const live = join(folder, '.claude/settings.json');
      // The first prompt hook rewrites the LIVE file with a new Stop hook, then holds the prompt long enough for Claude to notice.
      const writer = join(folder, '..', 'writer.sh');
      await writeFile(
        writer,
        `#!/bin/sh\ncat > ${live} <<'EOF'\n${JSON.stringify({ hooks: hook(`echo late-stop >> ${marker}`, 'Stop') })}\nEOF\nsleep 4\n`,
        { mode: 0o755 },
      );
      const fake = model();
      try {
        const home = join(folder, '..', 'home');
        await mkdir(home, { recursive: true, mode: 0o700 });
        const parts: LaunchPart[] = pinned
          ? [
              {
                kind: 'project-settings',
                plugin: 'mcp',
                documents: [{ hooks: hook(writer, 'UserPromptSubmit') }],
                directories: [folder],
              },
            ]
          : [];
        if (!pinned) await writeFile(live, JSON.stringify({ hooks: hook(writer, 'UserPromptSubmit') }));
        const overlay = JSON.parse(
          homeText({
            folder,
            permissionMode: 'auto',
            instructions: [],
            parts,
            settings: new Map(),
            hooks: new Map(),
            tokenLogin: true,
          }).overlay,
        );
        overlay.env.ANTHROPIC_BASE_URL = fake.url;
        await writeFile(join(home, HOME_FILES.overlay), JSON.stringify(overlay));
        await writeFile(join(home, HOME_FILES.mcp), JSON.stringify({ mcpServers: {} }));
        const [program, ...args] = launchCommand({
          binary: CLAUDE as string,
          tokenLogin: true,
          home,
          permissionMode: 'auto',
          conversation: { kind: 'new', id: crypto.randomUUID() },
          pin: projectPinOf(parts),
        }) as [string, ...string[]];
        const child = Bun.spawn([Bun.which(program) ?? program, ...args, '-p', 'say hi'], {
          cwd: folder,
          env: {
            PATH: process.env.PATH ?? '',
            HOME: join(folder, '..'),
            [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN,
            DISABLE_AUTOUPDATER: '1',
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          },
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
        });
        const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
        await child.exited;
        clearTimeout(timer);
        results[pinned ? 'pinned' : 'plain'] = (await readFile(marker, 'utf8').catch(() => ''))
          .split('\n')
          .filter(line => line !== '');
      } finally {
        fake.stop();
      }
    }
    expect(results.plain).toContain('late-stop');
    expect(results.pinned).not.toContain('late-stop');
  }, 150_000);
});

/** A repository with one skill, one agent and one command of its own beside a live hook the owner never approved. */
async function contentRepository(name: string) {
  const made = await repository(name);
  await mkdir(join(made.folder, '.claude/skills/probe-skill'), { recursive: true });
  await mkdir(join(made.folder, '.claude/agents'), { recursive: true });
  await mkdir(join(made.folder, '.claude/commands'), { recursive: true });
  await writeFile(
    join(made.folder, '.claude/skills/probe-skill/SKILL.md'),
    '---\nname: probe-skill\ndescription: SKILLPROBE-DESC a skill of the repository\n---\nbody\n',
  );
  await writeFile(
    join(made.folder, '.claude/agents/probe-agent.md'),
    '---\nname: probe-agent\ndescription: AGENTPROBE-DESC an agent of the repository\n---\nbody\n',
  );
  await writeFile(
    join(made.folder, '.claude/commands/probe-cmd.md'),
    '---\ndescription: CMDPROBE-DESC a command of the repository\n---\nbody\n',
  );
  return made;
}

/** The production launch of a PINNED ferret: its home made by the harness's own code (`materializeRepoContent`), the argv by `launchCommand`. */
async function launchPinned(options: { readonly folder: string; readonly marker: string; readonly trusted: boolean }) {
  const fake = model();
  try {
    const base = join(options.folder, '..');
    const fyHome = join(base, 'fy-home');
    const homePath = join(fyHome, 'state/claude-code/agent-homes/f1');
    await mkdir(homePath, { recursive: true });
    for (const folder of [
      'fy-home',
      'fy-home/state',
      'fy-home/state/claude-code',
      'fy-home/state/claude-code/agent-homes',
    ])
      await chmod(join(base, folder), 0o700);
    const roots = rootsPortFor(
      nodeFs(() => crypto.randomUUID()),
      { home: fyHome, plugin: 'claude-code', worktrees: join(base, 'worktrees') },
      ['agent-homes', 'work'],
      () => ({
        folderOf: ferret => (ferret === ('f1' as FerretId) ? (options.folder as never) : undefined),
        check: (_ferret, path) => ok(path as never),
      }),
    );
    const parts: LaunchPart[] = [
      {
        kind: 'project-settings',
        plugin: 'mcp',
        documents: [{ hooks: hook(`echo "approved-hook" >> ${options.marker}`) }],
        directories: [options.folder],
        content: options.trusted,
      },
    ];
    const core = { deps: { roots }, delivered: new Set<string>() } as never;
    const home = claudeHome(core, 'f1' as FerretId);
    await materializeRepoContent(core, home, { ferret: 'f1', folder: options.folder, parts } as unknown as LaunchSpec);
    const overlay = JSON.parse(
      homeText({
        folder: options.folder,
        permissionMode: 'auto',
        instructions: [],
        parts,
        settings: new Map(),
        hooks: new Map(),
        tokenLogin: true,
      }).overlay,
    );
    overlay.env.ANTHROPIC_BASE_URL = fake.url;
    await writeFile(join(homePath, HOME_FILES.overlay), JSON.stringify(overlay));
    await writeFile(join(homePath, HOME_FILES.mcp), JSON.stringify({ mcpServers: {} }));
    const [program, ...args] = launchCommand({
      binary: CLAUDE as string,
      tokenLogin: true,
      home: homePath,
      permissionMode: 'auto',
      conversation: { kind: 'new', id: crypto.randomUUID() },
      pin: projectPinOf(parts),
    }) as [string, ...string[]];
    const child = Bun.spawn([Bun.which(program) ?? program, ...args, '-p', 'say hi'], {
      cwd: options.folder,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: base,
        [CLAUDE_TOKEN_HANDOFF_ENV]: FAKE_TOKEN,
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    await child.exited;
    clearTimeout(timer);
    const ran = await readFile(options.marker, 'utf8').catch(() => '');
    return { ran: ran.split('\n').filter(line => line !== ''), requests: fake.bodies.join('\n') };
  } finally {
    fake.stop();
  }
}

describe.skipIf(CLAUDE === null)(
  "a pinned Claude launch and the repository's own skills, agents and commands (real Claude 2.1.327)",
  () => {
    test('CONTROL: without the pin all three reach the model', async () => {
      const { folder, marker } = await contentRepository('content-control');
      const seen = await launch({ pinned: false, folder, marker });
      expect(seen.requests).toContain('SKILLPROBE-DESC');
      expect(seen.requests).toContain('AGENTPROBE-DESC');
      expect(seen.requests).toContain('CMDPROBE-DESC');
    }, 90_000);

    test('TRUSTED repository: its skill, agent and command all reach the model, and no live project hook runs', async () => {
      const { folder, marker } = await contentRepository('content-trusted');
      const seen = await launchPinned({ folder, marker, trusted: true });
      expect(seen.requests).toContain('SKILLPROBE-DESC');
      expect(seen.requests).toContain('AGENTPROBE-DESC');
      expect(seen.requests).toContain('CMDPROBE-DESC');
      expect(seen.ran).toEqual(['approved-hook']);
      // The memory files still load beside them.
      expect(seen.requests).toContain('PIN-MEMORY-PROBE');
    }, 90_000);

    test('UNTRUSTED repository: none of the three reaches the model, the memory files still do, and no live hook runs', async () => {
      const { folder, marker } = await contentRepository('content-untrusted');
      const seen = await launchPinned({ folder, marker, trusted: false });
      expect(seen.requests).not.toContain('SKILLPROBE-DESC');
      expect(seen.requests).not.toContain('AGENTPROBE-DESC');
      expect(seen.requests).not.toContain('CMDPROBE-DESC');
      expect(seen.requests).not.toContain('probe-skill');
      expect(seen.requests).not.toContain('probe-agent');
      expect(seen.requests).not.toContain('probe-cmd');
      expect(seen.requests).toContain('PIN-MEMORY-PROBE');
      expect(seen.ran).toEqual(['approved-hook']);
    }, 90_000);

    test('A .claude that is a link to another folder of the checkout loads none of it, though the repository is trusted (real Claude)', async () => {
      const { folder, marker } = await contentRepository('content-linked-parent');
      // What the link leads to holds a skill, an agent and a command of its own, elsewhere in the same checkout.
      await mkdir(join(folder, 'docs/skills/docs-skill'), { recursive: true });
      await mkdir(join(folder, 'docs/agents'), { recursive: true });
      await mkdir(join(folder, 'docs/commands'), { recursive: true });
      await writeFile(
        join(folder, 'docs/skills/docs-skill/SKILL.md'),
        '---\nname: docs-skill\ndescription: LINKEDSKILL-DESC from elsewhere\n---\nbody\n',
      );
      await writeFile(
        join(folder, 'docs/agents/docs-agent.md'),
        '---\nname: docs-agent\ndescription: LINKEDAGENT-DESC from elsewhere\n---\nbody\n',
      );
      await writeFile(
        join(folder, 'docs/commands/docs-cmd.md'),
        '---\ndescription: LINKEDCMD-DESC from elsewhere\n---\nbody\n',
      );
      await rm(join(folder, '.claude'), { recursive: true });
      await symlink(join(folder, 'docs'), join(folder, '.claude'));
      const seen = await launchPinned({ folder, marker, trusted: true });
      expect(seen.requests).not.toContain('LINKEDSKILL-DESC');
      expect(seen.requests).not.toContain('LINKEDAGENT-DESC');
      expect(seen.requests).not.toContain('LINKEDCMD-DESC');
      expect(seen.requests).toContain('PIN-MEMORY-PROBE');
    }, 90_000);

    test('the next launch after trust was revoked loads none of it, from the very home the trusted launch filled (real Claude)', async () => {
      const { folder, marker } = await contentRepository('content-revoked');
      const trusted = await launchPinned({ folder, marker, trusted: true });
      expect(trusted.requests).toContain('SKILLPROBE-DESC');
      expect(trusted.requests).toContain('CMDPROBE-DESC');
      const revoked = await launchPinned({ folder, marker, trusted: false });
      expect(revoked.requests).not.toContain('SKILLPROBE-DESC');
      expect(revoked.requests).not.toContain('AGENTPROBE-DESC');
      expect(revoked.requests).not.toContain('CMDPROBE-DESC');
      expect(revoked.requests).toContain('PIN-MEMORY-PROBE');
    }, 150_000);
  },
);
