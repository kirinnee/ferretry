import { describe, expect, test } from 'bun:test';
import type { DecisionAnswer, DecisionRequest } from '../../contract/index.ts';
import {
  type CommandDecidePorts,
  commandForm,
  commandRequest,
  decideCommand,
  REFUSAL_HINTS,
} from '../../daemon/lib/index.ts';

/** Who decides a command the rules left open: the API may only refuse; nothing is ever a Yes; and only a bounded form leaves. */

type Reply = DecisionAnswer | null | Error;
const wake: DecisionAnswer = { verdict: 'wake', confidence: 0.95 };
const quiet: DecisionAnswer = { verdict: 'quiet', confidence: 0.95 };

function rig(reply: Reply) {
  const asked: DecisionRequest[] = [];
  const ports: CommandDecidePorts = {
    ask: async request => {
      asked.push(request);
      if (reply instanceof Error) throw reply;
      return reply;
    },
  };
  return { ports, asked };
}

describe('what leaves the machine: a bounded form built here', () => {
  test('keeps the program, plain flags and plain relative paths', () => {
    expect(commandForm('cargo test --release -p core src/lib.rs')).toBe('cargo test --release -p core src/lib.rs');
    expect(commandForm('  ls   -la  ')).toBe('ls -la');
  });

  test('hides a credential the vault does not know, however it is spelled', () => {
    const token = 'ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jK5';
    expect(commandForm(`curl -H Authorization:${token} https://x.test`)).not.toContain(token);
    expect(commandForm(`deploy --token ${token}`)).toBe('deploy <arg> <arg>');
    expect(commandForm(`API_KEY=${token} run`)).toBe('<arg>=<arg> run');
    expect(commandForm('cat .env')).toBe('cat <arg>');
    expect(commandForm('cat ~/.ssh/id_rsa')).toBe('cat <arg>');
    expect(commandForm('run --password hunter2')).toBe('run <arg> <arg>');
  });

  test('hides what cannot be classified: quotes, substitutions, urls, long blobs and absolute paths', () => {
    expect(commandForm('echo "a b" $(whoami) `id` https://u:p@h.test /etc/hosts')).toBe(
      'echo <arg> <arg> <arg> <arg> <arg> <arg>',
    );
    expect(commandForm(`run ${'a'.repeat(41)}`)).toBe('run <arg>');
  });

  test('keeps at most 24 words', () => {
    expect(commandForm(Array.from({ length: 40 }, (_, at) => `w${String(at)}`).join(' ')).split(' ')).toHaveLength(24);
  });
});

describe('the question', () => {
  test('carries the form, never the raw command, and says how many words were hidden', () => {
    const request = commandRequest({ command: 'deploy --token ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jK5' });
    expect(request.case).toBe('command');
    expect(request.text).toBe('Command: deploy <arg> <arg>');
    expect(request.text).not.toContain('ghp_');
    expect(request.context.facts).toEqual({ kind: 'shell', words: 3, hidden: 2 });
    expect(request.context.question).toContain('unsafe or unclear');
  });
});

describe('the decision', () => {
  test('the API saying NO refuses, as jev', async () => {
    const { ports, asked } = rig(wake);
    expect(await decideCommand(ports, { command: 'frobnicate' })).toEqual({
      safe: false,
      kind: 'other',
      hint: REFUSAL_HINTS.other,
      by: 'jev',
    });
    expect(asked).toHaveLength(1);
  });

  test('the API saying SAFE is no opinion, never a Yes: the rules refuse', async () => {
    expect(await decideCommand(rig(quiet).ports, { command: 'frobnicate' })).toBeUndefined();
  });

  test('no answer, or a port that throws, is no opinion', async () => {
    expect(await decideCommand(rig(null).ports, { command: 'x' })).toBeUndefined();
    expect(await decideCommand(rig(new Error('down')).ports, { command: 'x' })).toBeUndefined();
  });
});
