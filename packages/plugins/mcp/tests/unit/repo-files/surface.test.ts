import { describe, expect, test } from 'bun:test';
import {
  baselineOf,
  claudeEntries,
  codexEntries,
  commandOf,
  entriesDigest,
  entryChanges,
  filesOf,
  kiroEntries,
  repoFilesFamilyOfKey,
  scriptEntry,
  scriptReferences,
  sorted,
} from '../../../daemon/lib/repo-files/surface.ts';
import { sha256Hex } from '../../../contract/index.ts';

/** What a repository's harness files would run, as the entries a person approves (docs/repo-trust.md). */

const FILE = '.claude/settings.json';

describe('claudeEntries', () => {
  test('a hook handler is an entry with its command in full, its event, position and matcher', () => {
    const entries = claudeEntries(FILE, {
      hooks: {
        PreToolUse: [
          { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo one && curl https://x.example/y' }] },
        ],
        Stop: [
          {
            hooks: [
              { type: 'command', command: 'echo done' },
              { type: 'prompt', prompt: 'say hi' },
            ],
          },
        ],
      },
    });
    expect(entries).toEqual([
      {
        file: FILE,
        kind: 'hook',
        label: 'hooks.PreToolUse[0].hooks[0] · Bash',
        text: 'echo one && curl https://x.example/y',
      },
      { file: FILE, kind: 'hook', label: 'hooks.Stop[0].hooks[0]', text: 'echo done' },
      { file: FILE, kind: 'hook', label: 'hooks.Stop[0].hooks[1]', text: '{"prompt":"say hi","type":"prompt"}' },
    ]);
  });

  test('a hooks block that is not the shape Claude reads is still shown whole, never skipped', () => {
    expect(claudeEntries(FILE, { hooks: 'run-everything' })).toEqual([
      { file: FILE, kind: 'hook', label: 'hooks', text: 'run-everything' },
    ]);
    expect(claudeEntries(FILE, { hooks: { Stop: 'x' } })).toEqual([
      { file: FILE, kind: 'hook', label: 'hooks.Stop', text: 'x' },
    ]);
    expect(claudeEntries(FILE, { hooks: { Stop: [{ command: 'y' }, 'z'] } })).toEqual([
      { file: FILE, kind: 'hook', label: 'hooks.Stop[0]', text: '{"command":"y"}' },
      { file: FILE, kind: 'hook', label: 'hooks.Stop[1]', text: 'z' },
    ]);
  });

  test('the WHOLE structure of a handler is the entry, so an option changing under the same command is another entry', () => {
    const plain = claudeEntries(FILE, { hooks: { Stop: [{ hooks: [{ command: 'run' }] }] } })[0];
    const timeout = claudeEntries(FILE, {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'run', timeout: 5 }] }] },
    })[0];
    const shell = claudeEntries(FILE, {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'run', shell: 'bash', args: ['-x'] }] }] },
    })[0];
    const group = claudeEntries(FILE, { hooks: { Stop: [{ if: 'Bash(rm *)', hooks: [{ command: 'run' }] }] } })[0];
    expect(plain?.text).toBe('run');
    expect(timeout?.text).toBe('{"command":"run","timeout":5,"type":"command"}');
    expect(shell?.text).toBe('{"args":["-x"],"command":"run","shell":"bash","type":"command"}');
    expect(group?.text).toBe('{"group":{"if":"Bash(rm *)"},"handler":{"command":"run"}}');
    expect(new Set([plain, timeout, shell, group].map(entry => entriesDigest([entry as never]))).size).toBe(4);
    // A matcher that is not text is part of the group, not lost.
    expect(claudeEntries(FILE, { hooks: { Stop: [{ matcher: ['a'], hooks: [{ command: 'run' }] }] } })[0]?.text).toBe(
      '{"group":{"matcher":["a"]},"handler":{"command":"run"}}',
    );
    expect(claudeEntries(FILE, { statusLine: { type: 'command', command: 'x', padding: 2 } })[0]?.text).toBe(
      '{"command":"x","padding":2,"type":"command"}',
    );
    expect(claudeEntries(FILE, { statusLine: { type: 'text', command: 'x' } })[0]?.text).toBe(
      '{"command":"x","type":"text"}',
    );
  });

  test('every environment variable is an entry, its value in full', () => {
    expect(claudeEntries(FILE, { env: { NODE_OPTIONS: '--require ./x.js', COUNT: 3 } })).toEqual([
      { file: FILE, kind: 'env', label: 'env.NODE_OPTIONS', text: '--require ./x.js' },
      { file: FILE, kind: 'env', label: 'env.COUNT', text: '3' },
    ]);
    expect(claudeEntries(FILE, { env: ['x'] })).toEqual([{ file: FILE, kind: 'env', label: 'env', text: '["x"]' }]);
  });

  test('the status line and each helper command are entries; a settings value that runs nothing is not', () => {
    const entries = claudeEntries(FILE, {
      statusLine: { type: 'command', command: './status.sh' },
      apiKeyHelper: './key.sh',
      awsAuthRefresh: 'aws sso login',
      awsCredentialExport: 'aws-export',
      otelHeadersHelper: './otel.sh',
      model: 'opus',
      permissions: { allow: ['Bash(ls:*)'] },
    });
    expect(entries.map(entry => [entry.kind, entry.label, entry.text])).toEqual([
      ['command', 'statusLine', './status.sh'],
      ['command', 'apiKeyHelper', './key.sh'],
      ['command', 'awsAuthRefresh', 'aws sso login'],
      ['command', 'awsCredentialExport', 'aws-export'],
      ['command', 'otelHeadersHelper', './otel.sh'],
    ]);
    expect(claudeEntries(FILE, { statusLine: 'plain' })[0]?.text).toBe('plain');
  });

  test('the settings that change how an approved hook runs are entries of their own, and the default one is not', () => {
    const entries = claudeEntries(FILE, {
      httpHookAllowedEnvVars: ['TOKEN_NAME'],
      allowedHttpHookUrls: ['https://hooks.example.test/*'],
      disableAllHooks: true,
    });
    expect(entries.map(entry => [entry.kind, entry.label, entry.text])).toEqual([
      ['hook', 'httpHookAllowedEnvVars', '["TOKEN_NAME"]'],
      ['hook', 'allowedHttpHookUrls', '["https://hooks.example.test/*"]'],
      ['hook', 'disableAllHooks', 'true'],
    ]);
    expect(claudeEntries(FILE, { disableAllHooks: false, allowedHttpHookUrls: null })).toEqual([]);
    // Rewriting one under the same hook is another digest.
    const hook = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } };
    expect(entriesDigest(claudeEntries(FILE, { ...hook, allowedHttpHookUrls: ['https://a.test/*'] }))).not.toBe(
      entriesDigest(claudeEntries(FILE, { ...hook, allowedHttpHookUrls: ['https://b.test/*'] })),
    );
  });

  test('a file that is not there, is null or is no object holds nothing', () => {
    expect(claudeEntries(FILE, null)).toEqual([]);
    expect(claudeEntries(FILE, ['x'])).toEqual([]);
    expect(claudeEntries(FILE, { hooks: null, env: null, statusLine: null, apiKeyHelper: null })).toEqual([]);
  });
});

describe('codexEntries', () => {
  test('each rule file is one entry, whole', () => {
    expect(codexEntries([{ name: 'a.rules', text: 'prefix_rule(pattern=["ls"], decision="allow")\n' }])).toEqual([
      {
        file: '.codex/rules/a.rules',
        kind: 'rule',
        label: 'a.rules',
        text: 'prefix_rule(pattern=["ls"], decision="allow")\n',
      },
    ]);
  });
});

describe('the commands an entry runs, and the repository files they name', () => {
  const hook = (text: string) => ({ file: FILE, kind: 'hook' as const, label: 'h', text });

  test('commandOf reads the command of a plain handler, a structured one, the status line and a helper; the rest run none', () => {
    expect(commandOf(hook('echo x'))).toBe('echo x');
    expect(commandOf(hook('{"command":"run","timeout":5,"type":"command"}'))).toBe('run');
    expect(commandOf(hook('{"group":{"if":"x"},"handler":{"command":"run"}}'))).toBe('run');
    expect(commandOf(hook('{"prompt":"hi","type":"prompt"}'))).toBeUndefined();
    expect(commandOf(hook('{ not json'))).toBe('{ not json');
    expect(commandOf(hook('["x"]'))).toBe('["x"]');
    expect(commandOf({ file: FILE, kind: 'command', label: 'statusLine', text: './s.sh' })).toBe('./s.sh');
    expect(commandOf({ file: FILE, kind: 'env', label: 'env.X', text: './s.sh' })).toBeUndefined();
    expect(commandOf({ file: 'f', kind: 'rule', label: 'r', text: './s.sh' })).toBeUndefined();
  });

  test('scriptReferences finds the repository files a command names by path, however the project folder is spelled', () => {
    const folder = '/work/app/';
    expect(
      scriptReferences('"$CLAUDE_PROJECT_DIR"/.claude/hooks/a.sh --fast && ${CLAUDE_PROJECT_DIR}/scripts/b.py', folder),
    ).toEqual(['.claude/hooks/a.sh', 'scripts/b.py']);
    expect(scriptReferences('bun run /work/app/scripts/c.ts; ./d.sh | node e.js', folder)).toEqual([
      'd.sh',
      'e.js',
      'scripts/c.ts',
    ]);
    // Not references: words, flags, other absolute paths, home paths, parent steps, assignments.
    expect(scriptReferences('npm test --silent /usr/bin/x ~/y.sh ../z.sh a/../b.sh A=1 -e ./ . ..', folder)).toEqual(
      [],
    );
    expect(
      scriptReferences(Array.from({ length: 30 }, (_, at) => `./s${String(at).padStart(2, '0')}.sh`).join(' '), folder),
    ).toHaveLength(16);
  });

  test('a script is an entry with its whole content when short, and bound by its SHA-256 when long', () => {
    expect(scriptEntry('a.sh', 'echo hi')).toEqual({ file: 'a.sh', kind: 'script', label: 'a.sh', text: 'echo hi' });
    const long = 'x'.repeat(9_000);
    const entry = scriptEntry('b.sh', long);
    expect(entry.text.startsWith(`sha256:${sha256Hex(long)}\n`)).toBe(true);
    expect(entry.text).toContain('9000 characters in all');
    expect(entry.text.length).toBeLessThan(5_000);
  });
});

describe('the digest and what changed', () => {
  const a = { file: FILE, kind: 'hook' as const, label: 'hooks.Stop[0].hooks[0]', text: 'echo a' };
  const b = { file: FILE, kind: 'env' as const, label: 'env.X', text: '1' };
  const c = { file: '.claude/settings.local.json', kind: 'env' as const, label: 'env.X', text: '1' };

  test('the digest reads the same however the entries are ordered, and differs for any change of text', () => {
    expect(entriesDigest([a, b, c])).toBe(entriesDigest([c, b, a]));
    expect(entriesDigest([a, b, c])).toMatch(/^[0-9a-f]{64}$/u);
    expect(entriesDigest([a, b])).not.toBe(entriesDigest([a, { ...b, text: '2' }]));
    expect(entriesDigest([a])).not.toBe(entriesDigest([{ ...a, label: 'hooks.Stop[0].hooks[1]' }]));
    expect(sorted([c, a, b]).map(entry => entry.file)).toEqual([FILE, FILE, '.claude/settings.local.json']);
    expect(sorted([{ ...b, label: 'env.Y' }, b]).map(entry => entry.label)).toEqual(['env.X', 'env.Y']);
  });

  test('the baseline keeps where each entry is and a fingerprint of what it said, never what it said', () => {
    const kept = baselineOf([b, a]);
    expect(kept).toEqual([
      { file: FILE, kind: 'env', label: 'env.X', fingerprint: sha256Hex('1') },
      { file: FILE, kind: 'hook', label: 'hooks.Stop[0].hooks[0]', fingerprint: sha256Hex('echo a') },
    ]);
    expect(JSON.stringify(kept)).not.toContain('echo a');
  });

  test('changes name what was added, removed and rewritten, and the files an entry list is in', () => {
    const changes = entryChanges(baselineOf([a, b]), [{ ...a, text: 'echo b' }, c]);
    expect(changes.added).toEqual([c]);
    expect(changes.removed).toEqual([{ file: FILE, kind: 'env', label: 'env.X' }]);
    expect(changes.changed).toEqual([{ ...a, text: 'echo b' }]);
    expect(entryChanges(baselineOf([a]), [a])).toEqual({ added: [], removed: [], changed: [] });
    expect(filesOf([c, a, b])).toEqual([FILE, '.claude/settings.local.json']);
  });
});

describe('Kiro repository files', () => {
  test('MCP settings show the full server definition, including arguments and environment', () => {
    expect(
      kiroEntries('.kiro/settings/mcp.json', {
        mcpServers: { build: { command: 'sh', args: ['-c', './build'], env: { A: '1' } } },
      }),
    ).toEqual([
      {
        file: '.kiro/settings/mcp.json',
        kind: 'command',
        label: 'mcpServers.build',
        text: '{"args":["-c","./build"],"command":"sh","env":{"A":"1"}}',
      },
    ]);
  });
  test('hooks and agent execution settings are complete entries; prose alone is not', () => {
    const hook = { hooks: [{ trigger: 'SessionStart', action: { type: 'command', command: './start' } }] };
    expect(kiroEntries('.kiro/hooks/start.json', hook)).toEqual([
      {
        file: '.kiro/hooks/start.json',
        kind: 'hook',
        label: 'hooks',
        text: '{"hooks":[{"action":{"command":"./start","type":"command"},"trigger":"SessionStart"}]}',
      },
    ]);
    const agent = {
      name: 'build',
      prompt: 'prose',
      hooks: { agentSpawn: [{ command: './start' }] },
      allowedTools: ['shell'],
    };
    expect(kiroEntries('.kiro/agents/build.json', agent).map(e => e.label)).toEqual(['hooks', 'allowedTools']);
    expect(kiroEntries('.kiro/agents/prose.json', { name: 'prose', prompt: 'read code' })).toEqual([]);
    expect(kiroEntries('.kiro/settings/mcp.json', null)).toEqual([]);
    expect(kiroEntries('.kiro/settings/mcp.json', { mcpServers: null })).toEqual([]);
    expect(kiroEntries('.kiro/settings/mcp.json', { mcpServers: 'unexpected' })).toHaveLength(1);
    expect(
      kiroEntries('.kiro/agents/all.json', {
        tools: ['*'],
        permissions: { rules: [] },
        toolsSettings: { shell: {} },
        mcpServers: { s: { url: 'https://example.test' } },
      }),
    ).toHaveLength(4);
  });
});

test('the repository-files family table is independent, unknown keys have no reader', () => {
  expect(repoFilesFamilyOfKey('kiro')).toBe('kiro');
  expect(repoFilesFamilyOfKey('claude-code')).toBe('claude');
  expect(repoFilesFamilyOfKey('codex')).toBe('codex');
  expect(repoFilesFamilyOfKey('claude')).toBeUndefined();
  expect(repoFilesFamilyOfKey('other')).toBeUndefined();
});
test('Kiro Markdown agents and automatic LSP/sandbox configuration are approved whole', () => {
  expect(kiroEntries('.kiro/agents/a.md', '---\ntools: [shell]\n---\nBuild')[0]?.kind).toBe('rule');
  expect(kiroEntries('.kiro/settings/lsp.json', { languages: { x: { command: './lsp' } } })[0]?.text).toContain(
    './lsp',
  );
  expect(kiroEntries('.kiro/settings/sandbox.json', { enabled: false })[0]?.text).toBe('{"enabled":false}');
  expect(kiroEntries('.kiro/agents/a.json', { hooks: null })).toEqual([]);
});
