import { describe, it } from 'bun:test';
import type { LaunchPart } from '@ferretry/core-ferrets/contract';
import should from 'should';
import {
  CLAUDE_NO_QUESTIONS_FLAG,
  CLAUDE_STRICT_MCP_FLAG,
  homeText,
  launchCommand,
  launchEffort,
  settingsDocument,
  settingsFlags,
  channelsOn,
} from '../../../daemon/lib/harness/launch.ts';
import {
  API_KEY_SEED_NAME,
  API_KEY_SEED_SCRIPT,
  API_KEY_SEED_SHELL,
} from '../../../daemon/lib/harness/api-key-seed.ts';
import { parseEntries, parseEntry, parseUsage } from '../../../daemon/lib/harness/transcript.ts';
import { LIGHT_START_TOOLS } from '../../../contract/light-start.ts';
import { CLAUDE_PROMPTS_SEEN, fixedLayer } from '../../../daemon/lib/harness/fixed-layer.ts';
import { CLAUDE_COMPACTION_HOOKS } from '../../../daemon/lib/harness/compaction.ts';
import { withSignalHooks } from '../../../daemon/lib/harness/signal-hook.ts';
import { readdirSync } from 'node:fs';

const settings = new Map([
  ['b-theme', { settings: { theme: 'dark', model: 'one' } }],
  ['a-base', { settings: { model: 'zero', hooks: { Stop: [{ id: 1 }] } } }],
]);
const hooks = new Map([['audit', { hooks: { Stop: [{ id: 2 }], PreToolUse: [{ id: 3 }] } }]]);

describe('settingsDocument', () => {
  it('deep-merges disjoint nested permission settings without losing deny rules', () => {
    const settings = new Map([
      ['a-deny', { settings: { permissions: { deny: ['Bash(rm *)'], allow: ['Old'] } } }],
      ['b-allow', { settings: { permissions: { allow: ['Read'] } } }],
    ]);
    should(settingsDocument({ settings, hooks: new Map() })).eql({
      permissions: { deny: ['Bash(rm *)'], allow: ['Read'] },
    });
    should(settings.get('a-deny')?.settings.permissions.allow).eql(['Old']);
  });

  it('replaces scalars, null and arrays while empty object overlays preserve nested settings', () => {
    const settings = new Map([
      ['a', { settings: { a: { nested: true }, b: [1], c: { nested: true }, d: null } }],
      ['b', { settings: { a: {}, b: [2], c: null, d: { nested: true } } }],
    ]);
    should(settingsDocument({ settings, hooks: new Map() })).eql({
      a: { nested: true },
      b: [2],
      c: null,
      d: { nested: true },
    });
  });

  it('applies settings items in name order, so a later name wins a key', () => {
    should(settingsDocument({ settings, hooks: new Map(), effort: undefined })).containEql({
      theme: 'dark',
      model: 'one',
    });
  });

  it('appends each hooks item to the events the settings already carry', () => {
    const document = settingsDocument({ settings, hooks, effort: undefined });
    should(document.hooks).eql({ Stop: [{ id: 1 }, { id: 2 }], PreToolUse: [{ id: 3 }] });
  });

  it('persists the start request’s effort where /effort would write it', () => {
    should(settingsDocument({ settings: new Map(), hooks: new Map(), effort: 'high' })).eql({ effortLevel: 'high' });
  });

  it('is an empty document when nothing is declared', () => {
    should(settingsDocument({ settings: new Map(), hooks: new Map(), effort: undefined })).eql({});
  });
});

describe('homeText', () => {
  it('applies fixed launch precedence, onboarding and trust, and keeps the compaction hooks in its own overlay', () => {
    for (const permissionMode of ['auto', 'skip'] as const) {
      const userHook = { matcher: 'Read', hooks: [{ type: 'command', command: 'true' }] };
      const text = homeText({
        folder: '/work/repo',
        permissionMode,
        instructions: [],
        parts: [],
        effort: 'high',
        settings: new Map([
          [
            'user',
            {
              settings: {
                remoteControlAtStartup: true,
                permissions: { defaultMode: 'plan', deny: ['Bash(rm *)'] },
                skipAutoPermissionPrompt: false,
                skipDangerousModePermissionPrompt: false,
                hooks: { PreToolUse: [userHook] },
              },
            },
          ],
        ]),
        hooks: new Map(),
      });
      const mode = permissionMode === 'skip' ? 'bypassPermissions' : 'auto';
      const settings = JSON.parse(text.settings);
      should(settings.permissions).eql({ defaultMode: mode, deny: ['Bash(rm *)', ...LIGHT_START_TOOLS] });
      should(settings.remoteControlAtStartup).equal(false);
      should(settings.effortLevel).equal('high');
      should(settings.hooks.PreToolUse).eql([userHook]);
      const overlay = JSON.parse(text.overlay);
      should(overlay).eql({
        permissions: { defaultMode: mode },
        remoteControlAtStartup: false,
        ...(permissionMode === 'skip'
          ? { skipDangerousModePermissionPrompt: true }
          : { skipAutoPermissionPrompt: true }),
        hooks: withSignalHooks({ ...CLAUDE_COMPACTION_HOOKS }, permissionMode === 'auto'),
      });
      should(JSON.parse(text.claudeJson)).eql({
        hasCompletedOnboarding: true,
        hasCompletedClaudeInChromeOnboarding: true,
        ...CLAUDE_PROMPTS_SEEN,
        projects: { '/work/repo': { hasTrustDialogAccepted: true } },
      });
    }
  });

  it('keeps claude-code pending while item verbs and answer panels are stubs', () => {
    should(
      readdirSync(new URL('../../../ports-pending/', import.meta.url)).some(name => name.endsWith('.txt')),
    ).be.true();
  });

  const parts: LaunchPart[] = [
    { kind: 'mcp', name: 'docs', config: { command: 'docs-mcp' } },
    { kind: 'instruction', id: 'x', text: 'From a plugin.' },
    { kind: 'env', env: { A: '${secret:A}' } },
  ];

  it('writes instructions then instruction parts into the memory file', () => {
    const text = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [{ id: 'i', text: 'Be brief.\n' }],
      parts,
      settings: new Map(),
      hooks: new Map(),
    });
    should(text.memory).equal('Be brief.\n\nFrom a plugin.\n');
  });

  it('writes the MCP servers it was given beside Ferretry’s own, which is the only one when it was given none', () => {
    const withMcp = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      parts,
      settings: new Map(),
      hooks: new Map(),
    });
    should(Object.keys(JSON.parse(withMcp.mcp as string).mcpServers)).eql(['docs', 'ferretry']);
    should(JSON.parse(withMcp.mcp as string).mcpServers.docs).eql({ command: 'docs-mcp' });
    const without = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      parts: [],
      settings: new Map(),
      hooks: new Map(),
    });
    // The tools server is always there, so the file is always written.
    should(Object.keys(JSON.parse(without.mcp as string).mcpServers)).eql(['ferretry']);
    should(without.memory).equal('');
  });

  it('never writes an env part: the environment is the Vault’s, not a file’s', () => {
    const text = homeText({
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      parts,
      settings: new Map(),
      hooks: new Map(),
    });
    should(JSON.stringify(text)).not.containEql('secret:');
  });

  describe('the settings overlay a launch decides (v4 parity)', () => {
    const base = {
      folder: '/work',
      permissionMode: 'auto',
      instructions: [],
      settings: new Map(),
      hooks: new Map(),
    } as const;
    const overlayOf = (inputs: Partial<Parameters<typeof homeText>[0]>) =>
      JSON.parse(homeText({ ...base, parts: [], ...inputs }).overlay) as Record<string, unknown>;

    it('writes fastMode for a start that asked for it, and false for one that asked against it', () => {
      should(overlayOf({ fast: true }).fastMode).equal(true);
      should(overlayOf({ fast: false }).fastMode).equal(false);
    });

    it('leaves fastMode out when the start did not name it', () => {
      should('fastMode' in overlayOf({})).be.false();
    });

    it('writes a compact part as autoCompactWindow, the last one winning', () => {
      should(overlayOf({ parts: [{ kind: 'compact', at: 200_000 }] }).autoCompactWindow).equal(200_000);
      should(
        overlayOf({
          parts: [
            { kind: 'compact', at: 200_000 },
            { kind: 'compact', at: 250_000 },
          ],
        }).autoCompactWindow,
      ).equal(250_000);
      // With no `compact` part nothing is written: the harness never invents a window (the launch gate states 1M for a model known to hold it).
      should(overlayOf({})).not.have.property('autoCompactWindow');
    });

    it('writes a model part as the home’s own `model`, over the settings items, and never into the overlay a project cannot beat', () => {
      const settings = new Map([['mine', { settings: { model: 'opus[1m]', cleanupPeriodDays: 9 } }]]) as never;
      const text = homeText({ ...base, settings, parts: [{ kind: 'model', model: 'claude-opus-5-6[1m]' }] });
      should(JSON.parse(text.settings)).match({ model: 'claude-opus-5-6[1m]', cleanupPeriodDays: 9 });
      should(JSON.parse(text.overlay)).not.have.property('model');
      // With no part (a resume, another company's key) the person's own settings stand as they are.
      should(JSON.parse(homeText({ ...base, settings, parts: [] }).settings).model).equal('opus[1m]');
    });

    it('leaves the model part out where the settings themselves turn a cloud on, and only there', () => {
      const modelWith = (value: string, tokenLogin = false) =>
        JSON.parse(
          homeText({
            ...base,
            settings: new Map([
              ['mine', { settings: { model: 'mine', env: { CLAUDE_CODE_USE_BEDROCK: value } } }],
            ]) as never,
            parts: [{ kind: 'model', model: 'claude-opus-5-6' }],
            tokenLogin,
          }).settings,
        ).model;
      should(modelWith('1')).equal('mine');
      for (const off of ['', '0', 'false']) should(modelWith(off)).equal('claude-opus-5-6');
      // A token launch turns the cloud off itself, so the runtime's default counts there.
      should(modelWith('1', true)).equal('claude-opus-5-6');
    });

    it('carries fast mode and the compaction trigger together in the one overlay, and into no other file; env parts are not in it', () => {
      const text = homeText({
        ...base,
        parts: [
          { kind: 'env', env: { ANTHROPIC_BASE_URL: 'https://gateway.invalid' } },
          { kind: 'compact', at: 200_000 },
        ],
        fast: true,
      });
      const overlay = JSON.parse(text.overlay);
      should(overlay).not.have.property('env');
      should(overlay.fastMode).equal(true);
      should(overlay.autoCompactWindow).equal(200_000);
      should(text.settings).not.containEql('fastMode');
      should(text.settings).not.containEql('autoCompactWindow');
      should(text.settings).not.containEql('gateway.invalid');
    });
  });
});

describe('launchCommand', () => {
  const base = {
    binary: '/opt/bin/claude',
    home: '/state/claude-code/agent-homes/f1',
    permissionMode: 'auto' as const,
    conversation: { kind: 'new' as const, id: 'c-1' },
  };

  it('starts claude in the home with a session id and the auto permission mode', () => {
    should(launchCommand(base)).eql([
      'env',
      '-u',
      'CLAUDE_CODE_CHILD_SESSION',
      'CLAUDE_CONFIG_DIR=/state/claude-code/agent-homes/f1',
      'DISABLE_AUTOUPDATER=1',
      'CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1',
      'CLAUDE_CODE_AUTH_FAIL_EXIT_MS=120000',
      API_KEY_SEED_SHELL,
      '-c',
      API_KEY_SEED_SCRIPT,
      API_KEY_SEED_NAME,
      '/opt/bin/claude',
      '--settings',
      '/state/claude-code/agent-homes/f1/launch-settings.json',
      '--permission-mode',
      'auto',
      CLAUDE_NO_QUESTIONS_FLAG,
      CLAUDE_STRICT_MCP_FLAG,
      '--mcp-config',
      '/state/claude-code/agent-homes/f1/mcp.json',
      '--session-id',
      'c-1',
    ]);
  });

  it('resumes by the harness conversation id, with the model last and the MCP file named', () => {
    const argv = launchCommand({
      ...base,
      permissionMode: 'skip',
      model: 'claude-opus-5-5',
      conversation: { kind: 'resume', id: 'c-9' },
    });
    should(argv.slice(argv.indexOf('--permission-mode'))).eql([
      '--permission-mode',
      'bypassPermissions',
      CLAUDE_NO_QUESTIONS_FLAG,
      CLAUDE_STRICT_MCP_FLAG,
      '--mcp-config',
      '/state/claude-code/agent-homes/f1/mcp.json',
      '--resume',
      'c-9',
      '--model',
      'claude-opus-5-5',
    ]);
  });
});

describe('launchEffort: the level on the command line, for Claude reads none from the home (measured)', () => {
  const item = (settings: Record<string, unknown>, flags?: readonly string[]) =>
    new Map([['mine', { settings, ...(flags === undefined ? {} : { flags }) }]]) as never;

  it('is the level that was picked, before the one of the person’s own settings', () => {
    should(launchEffort('High', new Map())).equal('high');
    should(launchEffort('max', item({ effortLevel: 'low' }))).equal('max');
    should(launchEffort('high', item({}, ['--effort', 'low']))).equal('high');
  });

  it('is the person’s own level where nothing was picked, and nothing where nobody said one', () => {
    should(launchEffort(undefined, item({ effortLevel: 'xhigh' }))).equal('xhigh');
    should(launchEffort(' ', item({ effortLevel: 'low' }))).equal('low');
    should(launchEffort(undefined, item({ effortLevel: 3 }))).be.undefined();
    should(launchEffort(undefined, new Map())).be.undefined();
  });

  it('leaves the --effort flag of a settings item alone where nothing was picked', () => {
    for (const flags of [['--effort', 'max'], ['--effort=max']])
      should(launchEffort(undefined, item({ effortLevel: 'low' }, flags))).be.undefined();
  });

  it('stands before the model, after every flag of the settings items', () => {
    const argv = launchCommand({
      binary: '/opt/bin/claude',
      home: '/h',
      permissionMode: 'auto',
      conversation: { kind: 'new', id: 'c-1' },
      flags: ['--effort', 'low'],
      effort: 'max',
      model: 'claude-opus-5-5',
    });
    should(argv.slice(-4)).eql(['--effort', 'max', '--model', 'claude-opus-5-5']);
    should(argv.filter(word => word.startsWith('--effort'))).eql(['--effort=low', '--effort']);
  });
});

describe('launchCommand with settings flags', () => {
  const base = {
    binary: '/opt/bin/claude',
    home: '/state/claude-code/agent-homes/f1',
    permissionMode: 'auto' as const,
    conversation: { kind: 'resume' as const, id: 'c-1' },
    model: 'claude-opus-5-5',
  };
  /** The words after the seeded shell's own: what claude is `exec`ed with. */
  const claudeWords = (argv: readonly string[]): readonly string[] => argv.slice(argv.indexOf(base.binary));
  const OVERLAY = '/state/claude-code/agent-homes/f1/launch-settings.json';
  /** The disposable word the launch puts right after the items' flags. */
  const OVERLAY_COPY = `--settings=${OVERLAY}`;

  it('passes every flag, any flag, as its own word (its value attached) and in order, before the launch’s own flags', () => {
    const flags = ['--some-future-flag', 'a value with spaces', '--verbose', '--add-dir', '/a', '--add-dir=/b'];
    const words = claudeWords(launchCommand({ ...base, flags }));

    should(words.slice(1, 5)).eql([
      '--some-future-flag=a value with spaces',
      '--verbose',
      '--add-dir=/a',
      '--add-dir=/b',
    ]);
    should(words.slice(5, 8)).eql([OVERLAY_COPY, '--settings', OVERLAY]);
  });

  it('a bare --, a subcommand and a positional in the items never reach the argv, so the launch’s flags stay flags', () => {
    const words = claudeWords(launchCommand({ ...base, flags: ['mcp', '--', 'update', '--keep', '--'] }));

    should(words.slice(0, 4)).eql(['/opt/bin/claude', '--keep', OVERLAY_COPY, '--settings']);
    should(words.includes('--')).be.false();
    should(words.includes('mcp')).be.false();
  });

  it('an item flag left valueless at the end (--model, --add-dir) takes the disposable word, never a launch flag', () => {
    for (const last of ['--model', '--add-dir']) {
      const words = claudeWords(launchCommand({ ...base, flags: ['--verbose', last] }));
      const at = words.indexOf(last);

      should(words.slice(at, at + 4)).eql([last, OVERLAY_COPY, '--settings', OVERLAY]);
    }
  });

  it('keeps the launch’s own flags authoritative: the permission mode, the conversation, the home files and the model', () => {
    const words = claudeWords(
      launchCommand({
        ...base,
        flags: [
          '--permission-mode',
          'bypassPermissions',
          '--dangerously-skip-permissions',
          '--session-id',
          'evil',
          '--resume',
          'other',
          '--settings',
          'x.json',
          '--mcp-config',
          'x.json',
          '--model',
          'cheap',
          '--keep',
        ],
      }),
    );

    should(words).eql([
      '/opt/bin/claude',
      '--model=cheap',
      '--keep',
      OVERLAY_COPY,
      '--settings',
      OVERLAY,
      '--permission-mode',
      'auto',
      CLAUDE_NO_QUESTIONS_FLAG,
      CLAUDE_STRICT_MCP_FLAG,
      '--mcp-config',
      '/state/claude-code/agent-homes/f1/mcp.json',
      '--resume',
      'c-1',
      // The model the launch decides is LAST, so it wins over the item's own `--model`.
      '--model',
      'claude-opus-5-5',
    ]);
  });

  it('is the same argv with no flags, and with none given', () => {
    should(launchCommand({ ...base, flags: [] })).eql(launchCommand(base));
  });
});

describe('settingsFlags', () => {
  it('appends every selected item’s flags item by item in name order, and skips an item with none', () => {
    const items = new Map([
      ['z-last', { settings: {}, flags: ['--a', '1'] }],
      ['a-none', { settings: { theme: 'dark' } }],
      ['m-middle', { settings: {}, flags: ['--b'] }],
    ]);

    should(settingsFlags(items)).eql(['--b', '--a', '1']);
  });
});

describe('transcript', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  const user = JSON.stringify({
    type: 'user',
    uuid: 'u1',
    timestamp: '2026-11-01T10:00:00.000Z',
    message: { role: 'user', content: 'hello' },
  });
  const assistant = JSON.stringify({
    type: 'assistant',
    uuid: 'a1',
    timestamp: '2026-11-01T10:00:05.000Z',
    message: {
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'hi there' }],
      usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 100 },
    },
  });
  const tool = JSON.stringify({
    type: 'assistant',
    uuid: 'a2',
    timestamp: '2026-11-01T10:00:06.000Z',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash' }] },
  });

  it('reads conversation records and skips every other kind of line', () => {
    const entries = parseEntries(bytes([user, '{"type":"summary"}', 'not json', assistant, '', tool].join('\n')));
    should(entries.map(entry => [entry.id, entry.role, entry.text])).eql([
      ['u1', 'user', 'hello'],
      ['a1', 'assistant', 'hi there'],
      ['a2', 'tool', undefined],
    ]);
  });

  describe('#45 the harness’s own input-queue records travel as input-proof entries', () => {
    const queueOp = (operation: string, content: unknown, timestamp: unknown = '2026-11-01T10:00:02.000Z') =>
      JSON.stringify({ type: 'queue-operation', operation, timestamp, content });
    const drained = (extra: Record<string, unknown> = {}, attachment: Record<string, unknown> = {}) =>
      JSON.stringify({
        type: 'attachment',
        uuid: 'att-1',
        timestamp: '2026-11-01T10:00:09.000Z',
        attachment: {
          type: 'queued_command',
          commandMode: 'prompt',
          prompt: 'FIXTURE typed mid-turn',
          origin: { kind: 'human' },
          timestamp: '2026-11-01T10:00:03.000Z',
          ...attachment,
        },
        ...extra,
      });

    it('should read a held and a released prompt as system entries named by their byte offset, never as a message', () => {
      const held = queueOp('enqueue', 'FIXTURE held');
      const entries = parseEntries(bytes([user, held, queueOp('remove', 'FIXTURE held')].join('\n')));
      const second = user.length + 1;
      const third = second + held.length + 1;
      should(entries.map(entry => [entry.id, entry.role, entry.text, entry.data])).eql([
        ['u1', 'user', 'hello', undefined],
        [`queue-operation:${second}`, 'system', 'FIXTURE held', { proof: 'queue-operation', operation: 'enqueue' }],
        [`queue-operation:${third}`, 'system', 'FIXTURE held', { proof: 'queue-operation', operation: 'remove' }],
      ]);
    });

    it('should name a record without an id the same way whichever window reads it, whatever bytes precede the window', () => {
      const drain = drained({ uuid: undefined });
      // An invalid byte decodes to a 3-byte character: a count over decoded text would drift with where the window starts.
      const file = Buffer.concat([
        Buffer.from(`${user}\n`),
        Buffer.from([0xff, 0xfe, 0xff, 0x0a]),
        Buffer.from(`${queueOp('enqueue', 'FIXTURE held')}\n${drain}\n`),
      ]);
      const whole = parseEntries(file);
      const from = user.length + 1 + 4;
      const cut = parseEntries(file.subarray(from), from);
      should(whole.slice(1).map(entry => entry.id)).eql(cut.map(entry => entry.id));
      should(new Set(whole.map(entry => entry.id)).size).equal(3);
    });

    it('should skip a queue record it cannot use: another operation, no text, or no time', () => {
      should(parseEntry(queueOp('popAll', 'x'))).be.undefined();
      should(parseEntry(queueOp('enqueue', 7))).be.undefined();
      should(parseEntry(queueOp('enqueue', 'x', 'soon'))).be.undefined();
    });

    it('should read a drained human prompt as a system entry carrying when the person typed it', () => {
      should(parseEntry(drained())).eql({
        id: 'att-1',
        at: '2026-11-01T10:00:09.000Z',
        role: 'system',
        text: 'FIXTURE typed mid-turn',
        data: { proof: 'queued-prompt', originatedAt: '2026-11-01T10:00:03.000Z' },
      });
    });

    it('should read a drain whose prompt is content blocks, and fall back to the record’s own time and an ordinal id', () => {
      const entry = parseEntry(
        JSON.stringify({
          type: 'attachment',
          timestamp: '2026-11-01T10:00:09.000Z',
          attachment: {
            type: 'queued_command',
            commandMode: 'prompt',
            origin: { kind: 'human' },
            prompt: [{ type: 'text', text: 'FIXTURE one' }, { type: 'image' }, { type: 'text', text: 'FIXTURE two' }],
          },
        }),
        4,
      );
      should(entry).eql({
        id: 'queued-prompt:4',
        at: '2026-11-01T10:00:09.000Z',
        role: 'system',
        text: 'FIXTURE one\nFIXTURE two',
        data: { proof: 'queued-prompt', originatedAt: '2026-11-01T10:00:09.000Z' },
      });
    });

    it('should skip a drain that is not a human prompt: another kind, mode or origin, or no text', () => {
      should(parseEntry(drained({}, { type: 'other' }))).be.undefined();
      should(parseEntry(drained({}, { commandMode: 'bash' }))).be.undefined();
      should(parseEntry(drained({}, { origin: { kind: 'task-notification' } }))).be.undefined();
      should(parseEntry(drained({}, { prompt: '   ' }))).be.undefined();
      should(parseEntry(drained({}, { prompt: [{ type: 'image' }] }))).be.undefined();
      should(parseEntry(JSON.stringify({ type: 'attachment', attachment: { type: 'queued_command' } }))).be.undefined();
    });

    it('should use the drain’s own time when the record carries none, and none when neither does', () => {
      const lone = JSON.parse(drained()) as Record<string, unknown>;
      delete lone.timestamp;
      should(parseEntry(JSON.stringify(lone))?.at).equal('2026-11-01T10:00:03.000Z');
      const attachment = lone.attachment as Record<string, unknown>;
      delete attachment.timestamp;
      should(parseEntry(JSON.stringify(lone))).be.undefined();
    });
  });

  it('refuses a record with no id or a bad time', () => {
    should(parseEntry('{"type":"user","message":{"content":"x"}}')).be.undefined();
    should(parseEntry('{"type":"user","uuid":"u","timestamp":"soon"}')).be.undefined();
  });

  it('skips a line that is not JSON when it reads what the turns spent, and keeps the turns on either side', () => {
    const lines = [user, 'not json {', '', assistant].join('\n');
    should(parseUsage(lines).map(turn => [turn.turn, turn.model])).eql([[1, 'claude-opus-5-5']]);
  });

  it("reads a real call as it is: input 148 is Anthropic's uncached input, the cache read stands beside it", () => {
    const line = JSON.stringify({
      type: 'assistant',
      uuid: 'a9',
      timestamp: '2026-11-01T10:00:09.000Z',
      message: {
        role: 'assistant',
        content: [],
        usage: {
          input_tokens: 148,
          output_tokens: 30,
          cache_read_input_tokens: 12_992,
          cache_creation_input_tokens: 0,
        },
      },
    });
    should(parseUsage(line)).eql([
      {
        turn: 1,
        at: '2026-11-01T10:00:09.000Z',
        inputTokens: 148,
        outputTokens: 30,
        cacheReadTokens: 12_992,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it('reads what each assistant turn spent', () => {
    should(parseUsage([user, assistant].join('\n'))).eql([
      {
        turn: 1,
        at: '2026-11-01T10:00:05.000Z',
        model: 'claude-opus-5-5',
        inputTokens: 10,
        outputTokens: 4,
        cacheReadTokens: 100,
      },
    ]);
  });
});

describe('the question tool (^A527, again 2026-11-17: withheld from EVERY ferret, with no setting to turn it back on)', () => {
  const inputs = (mode?: 'interactive' | 'auto') => ({
    binary: '/opt/bin/claude',
    home: '/fy/agent-homes/f1',
    permissionMode: 'auto' as const,
    conversation: { kind: 'new' as const, id: 'conv-1' },
    ...(mode === undefined ? {} : { mode }),
  });

  it('spells the flag exactly as the Runtimes wrapper does', () => {
    should(CLAUDE_NO_QUESTIONS_FLAG).equal('--disallowed-tools=AskUserQuestion');
  });

  it('carries the flag exactly once in every argv, new or resumed, interactive, auto or with no mode', () => {
    for (const conversation of [
      { kind: 'new' as const, id: 'c' },
      { kind: 'resume' as const, id: 'c' },
    ]) {
      for (const mode of ['interactive', 'auto', undefined] as const)
        should(launchCommand({ ...inputs(mode), conversation }).filter(word => word === CLAUDE_NO_QUESTIONS_FLAG)).eql([
          CLAUDE_NO_QUESTIONS_FLAG,
        ]);
    }
  });

  it('hands the same argv to every mode: nothing about the ferret can turn the tool back on', () => {
    should(launchCommand(inputs('interactive'))).eql(launchCommand(inputs('auto')));
    should(launchCommand(inputs('interactive'))).eql(launchCommand(inputs()));
  });

  // M7: a runtime that turns the tool back on has its open form read off the pane, so the layer writes no hook for it.
  it('writes no PreToolUse hook on AskUserQuestion, so the flag overlay carries the compaction and report hooks alone', () => {
    for (const mode of ['auto', 'skip'] as const) {
      should(fixedLayer(mode, '/f').overlay.hooks).eql(
        withSignalHooks({ ...CLAUDE_COMPACTION_HOOKS }, mode === 'auto'),
      );
      should(JSON.stringify(fixedLayer(mode, '/f'))).not.containEql('AskUserQuestion');
    }
  });
});

describe('Ferretry’s message channel in a launch (the pure parts)', () => {
  const FLAG = '--dangerously-load-development-channels=server:ferretry';
  const account = (organizationType?: string): LaunchPart => ({
    kind: 'account',
    ...(organizationType === undefined ? {} : { organizationType }),
  });
  const inputs = {
    folder: '/work',
    permissionMode: 'auto' as const,
    instructions: [],
    settings: new Map(),
    hooks: new Map(),
  };

  it('is on for a claude_max login unless the setting says otherwise, and off for every other type or none', () => {
    should([
      channelsOn(undefined, [account('claude_max')]),
      channelsOn(undefined, [account('claude_enterprise')]),
      channelsOn(undefined, [account('claude_team')]),
      channelsOn(undefined, [account()]),
      channelsOn(undefined, []),
      channelsOn(false, [account('claude_max')]),
      channelsOn(true, [account('claude_enterprise')]),
      channelsOn(true, []),
    ]).eql([true, false, false, false, false, false, true, true]);
  });

  it("keeps the person's profile rules the LAST words of the memory, after the channel instruction", () => {
    const memory =
      homeText({
        ...inputs,
        channels: true,
        parts: [{ kind: 'instruction', id: 'profile-rules', text: 'PERSON-RULE END-OF-RULES' }],
      }).memory ?? '';

    should(memory.indexOf('<channel source="ferretry">')).greaterThan(-1);
    should(memory.indexOf('<channel source="ferretry">')).lessThan(memory.indexOf('PERSON-RULE'));
    should(memory.trimEnd().endsWith('END-OF-RULES')).equal(true);
  });

  it('adds the tools server (last, FY_TOKEN emptied, the launch marker set) and the instruction only when on', () => {
    const on = homeText({
      ...inputs,
      channels: true,
      fyCommand: '/opt/fy',
      parts: [{ kind: 'mcp', name: 'ferretry', config: { command: 'someone-else' } }],
    });
    const server = (JSON.parse(on.mcp ?? '{}') as { mcpServers: Record<string, unknown> }).mcpServers.ferretry;

    should(server).eql({
      type: 'stdio',
      command: '/opt/fy',
      args: ['mcp', 'serve'],
      env: { FY_TOKEN: '', FERRETRY_CHANNEL: '1' },
    });
    should(on.memory).containEql('<channel source="ferretry">');

    const defaulted = homeText({ ...inputs, channels: true, parts: [] });
    should(
      (JSON.parse(defaulted.mcp ?? '{}') as { mcpServers: { ferretry: { command: string } } }).mcpServers.ferretry
        .command,
    ).equal('fy');

    // Channels OFF still carries the tools server (one `ferretry` server, a profile's own never replacing it), without the channel marker.
    for (const parts of [[], [{ kind: 'mcp' as const, name: 'ferretry', config: { command: 'someone-else' } }]]) {
      const off = homeText({ ...inputs, fyCommand: '/opt/fy', parts });
      const servers = (JSON.parse(off.mcp ?? '{}') as { mcpServers: Record<string, unknown> }).mcpServers;
      should(Object.keys(servers)).eql(['ferretry']);
      should(servers.ferretry).eql({
        type: 'stdio',
        command: '/opt/fy',
        args: ['mcp', 'serve'],
        env: { FY_TOKEN: '' },
      });
      should(off.memory).not.containEql('<channel');
    }
    const offDefault = homeText({ ...inputs, parts: [] });
    should(
      (JSON.parse(offDefault.mcp ?? '{}') as { mcpServers: { ferretry: { command: string } } }).mcpServers.ferretry
        .command,
    ).equal('fy');
  });

  it('puts the channel flag in the argv once, names the MCP file even with no profile server, and is otherwise unchanged', () => {
    const base = {
      binary: '/opt/bin/claude',
      home: '/h',
      permissionMode: 'auto' as const,
      conversation: { kind: 'new' as const, id: 'c-1' },
    };
    const on = launchCommand({ ...base, channels: true });

    should(on.filter(word => word === FLAG)).have.length(1);
    should(on[on.indexOf('--mcp-config') + 1]).equal('/h/mcp.json');
    should(on.indexOf(FLAG)).be.below(on.indexOf('--session-id'));
    should(launchCommand({ ...base, channels: false })).eql(launchCommand(base));
    // Off: the same MCP file is named (it always holds the tools server), but the channel flag is not on the argv.
    const off = launchCommand(base);
    should(off[off.indexOf('--mcp-config') + 1]).equal('/h/mcp.json');
    should(off).not.containEql(FLAG);
  });
});

describe('an item that sets --permission-mode is dropped at every start, as the held sentence says', () => {
  const base = {
    binary: '/opt/bin/claude',
    home: '/state/claude-code/agent-homes/f1',
    permissionMode: 'auto' as const,
    flags: ['--permission-mode', 'bypassPermissions', '--dangerously-skip-permissions'],
  };

  for (const [name, conversation] of [
    ['a fresh start', { kind: 'new' as const, id: 'c-1' }],
    ['a resume', { kind: 'resume' as const, id: 'c-1' }],
  ] as const) {
    it(`${name} holds the launch's own permission mode and not the item's`, () => {
      const argv = launchCommand({ ...base, conversation });

      should(argv.join(' ')).not.containEql('bypassPermissions');
      should(argv).not.containEql('--dangerously-skip-permissions');
      should(argv.filter(word => word === '--permission-mode')).eql(['--permission-mode']);
      should(argv[argv.indexOf('--permission-mode') + 1]).equal('auto');
    });
  }
});
