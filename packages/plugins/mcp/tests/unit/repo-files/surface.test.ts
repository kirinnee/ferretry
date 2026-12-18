import { describe, expect, test } from 'bun:test';
import {
  claudeEntries,
  codexEntries,
  entriesDigest,
  entryChanges,
  filesOf,
  sorted,
} from '../../../daemon/lib/repo-files/surface.ts';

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

  test('changes name what was added, removed and rewritten, and the files an entry list is in', () => {
    const changes = entryChanges([a, b], [{ ...a, text: 'echo b' }, c]);
    expect(changes.added).toEqual([c]);
    expect(changes.removed).toEqual([b]);
    expect(changes.changed).toEqual([{ before: a, after: { ...a, text: 'echo b' } }]);
    expect(filesOf([c, a, b])).toEqual([FILE, '.claude/settings.local.json']);
  });
});
