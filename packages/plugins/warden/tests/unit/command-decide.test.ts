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

describe('what leaves the machine: only words of a fixed local vocabulary', () => {
  test('keeps a known program and its own built-in subcommand, exactly spelled', () => {
    expect(commandForm('cargo test')).toBe('cargo test');
    expect(commandForm('  git \t status  ')).toBe('git status');
    expect(commandForm('cat')).toBe('cat');
    expect(commandForm('')).toBe('');
  });

  test('replaces everything else by its kind, whatever it looks like: a short unknown credential is never a name', () => {
    // A short credential as a positional, as an option value, as an unknown option, as an assignment, as a path-looking word.
    expect(commandForm('cargo hunter2')).toBe('cargo <value>');
    expect(commandForm('cargo test --release hunter2')).toBe('cargo test <flag> <value>');
    expect(commandForm('cargo --key hunter2')).toBe('cargo <flag> <value>');
    expect(commandForm('cargo --key=hunter2')).toBe('cargo <flag>=<value>');
    expect(commandForm('cat abc/def ~/x ./y ..\\z')).toBe('cat <path> <path> <path> <path>');
    expect(commandForm('head -n 5 pin1234')).toBe('head <flag> <number> <value>');
    expect(commandForm('acme_prod_9f3k')).toBe('<value>');
  });

  test('a word that spells a vocabulary word is a placeholder everywhere but in its own position', () => {
    // The outbound request, not just the form.
    const outbound = (command: string) => commandRequest({ command }).text;
    // The value of a flag, whatever the flag is
    expect(outbound('cargo --password status')).toBe('Command: cargo <flag> <value>');
    expect(outbound('npm --workspace test run')).toBe('Command: npm <flag> <value> <value>');
    expect(outbound('kubectl -l build get')).toBe('Command: kubectl <flag> <value> <value>');
    // An operand
    expect(outbound('cat status')).toBe('Command: cat <value>');
    expect(outbound('git log status')).toBe('Command: git log <value>');
    expect(outbound('status cargo')).toBe('Command: <value> <value>');
    // Inside quotes, after an escape, an expansion or a separator: the words split on spaces are not the command's words
    expect(outbound('cargo "build status --release"')).toBe('Command: cargo <value> <value> <flag>');
    expect(outbound('cargo\\ test build')).toBe('Command: <path> <value> <value>');
    expect(outbound('cargo $(cat pin) --release')).toBe('Command: cargo <value> <value> <flag>');
    expect(outbound('git status; cargo test')).toBe('Command: git <value> <value> <value>');
    expect(outbound('cargo test\nstatus --json')).toBe('Command: cargo <value> <flag>');
    // A space the shell does not split on is part of the word
    expect(outbound('cargo\u00a0test build')).toBe('Command: <value> <value>');
    expect(outbound('yarn version\u00a0')).toBe('Command: yarn <value>');
  });

  test('a flag is never sent by name: it may be a value, text to print, or the project’s own', () => {
    for (const command of [
      'rg -r --watch a',
      'echo --release build',
      'test -h --watch',
      'go test --release',
      'pytest --release',
      'cargo test -- --json',
      '--help cargo',
    ])
      expect(commandRequest({ command }).text).not.toMatch(/ --?[a-z]/u);
  });

  test('after a leading assignment nothing is named: it can choose which program the name finds', () => {
    expect(commandForm('TOKEN=abc123 cargo test')).toBe('<assign> <value> <value>');
    expect(commandForm("KEY='x cargo test' bun test")).toBe('<assign> <value> <value> <value> <value>');
  });

  test('a name the project chose is never a subcommand, however ordinary it reads', () => {
    for (const program of ['make', 'task', 'just', 'gradle', 'mvn', 'cmake', 'yarn', 'git'])
      expect(commandRequest({ command: `${program} build` }).text).toBe(`Command: ${program} <value>`);
    expect(commandForm('npm run build')).toBe('npm run <value>');
    expect(commandForm('cargo clippy')).toBe('cargo <value>');
  });

  test('a word that merely contains a vocabulary word is not one', () => {
    expect(commandForm('cargo testing build2 Cargo')).toBe('cargo <value> <value> <value>');
  });

  test('hides a long token and a real-looking secret path as well', () => {
    const token = 'ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jK5';
    expect(commandForm(`curl -H Authorization:${token} https://x.test`)).toBe('<value> <flag> <value> <path>');
    expect(commandForm('cat .env ~/.ssh/id_rsa')).toBe('cat <path> <path>');
  });

  test('keeps at most 24 words', () => {
    expect(commandForm(Array.from({ length: 40 }, () => 'cargo').join(' ')).split(' ')).toHaveLength(24);
  });
});

describe('the question', () => {
  test('carries the form, never the raw command, and says how many words were hidden', () => {
    const request = commandRequest({
      command: 'cargo deploy hunter2 --token ghp_aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD1fH3jK5',
    });
    expect(request.case).toBe('command');
    expect(request.text).toBe('Command: cargo <value> <value> <flag> <value>');
    expect(request.text).not.toContain('ghp_');
    expect(request.text).not.toContain('hunter2');
    expect(request.context.facts).toEqual({ kind: 'shell', words: 5, hidden: 4 });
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
