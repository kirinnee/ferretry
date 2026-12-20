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
  test('keeps known programs, subcommands and flags, exactly spelled', () => {
    expect(commandForm('cargo test --release')).toBe('cargo test --release');
    expect(commandForm('  git   status -a  ')).toBe('git status -a');
    expect(commandForm('bun test --frozen-lockfile')).toBe('bun test --frozen-lockfile');
  });

  test('replaces everything else by its kind, whatever it looks like: a short unknown credential is never a name', () => {
    // A short credential as a positional, as an option value, as an unknown option, as an assignment, as a path-looking word.
    expect(commandForm('cargo hunter2')).toBe('cargo <value>');
    expect(commandForm('cargo test --release hunter2')).toBe('cargo test --release <value>');
    expect(commandForm('cargo --key hunter2')).toBe('cargo <flag> <value>');
    expect(commandForm('cargo --key=hunter2')).toBe('cargo <flag>=<value>');
    expect(commandForm('cargo --release=hunter2')).toBe('cargo <flag>=<value>');
    expect(commandForm('TOKEN=abc123 cargo test')).toBe('<assign> cargo test');
    expect(commandForm('cat abc/def ~/x ./y ..\\z')).toBe('cat <path> <path> <path> <path>');
    expect(commandForm('head -n 5 pin1234')).toBe('head <flag> <number> <value>');
    expect(commandForm('acme_prod_9f3k')).toBe('<value>');
  });

  test('a word that spells a vocabulary word is still a placeholder after a flag that may take a value, and as an operand', () => {
    // The outbound request, not just the form: a credential that spells a known word, as the value of a credential flag.
    const outbound = commandRequest({ command: 'cargo --password status' });
    expect(outbound.text).toBe('Command: cargo <flag> <value>');
    expect(outbound.text).not.toContain('status');
    expect(commandForm('cargo --token build')).toBe('cargo <flag> <value>');
    expect(commandForm('cargo --key=test')).toBe('cargo <flag>=<value>');
    expect(commandForm('cat status')).toBe('cat <value>');
    expect(commandForm('git log status')).toBe('git log <value>');
    expect(commandForm('head -n 5 pin1234')).toBe('head <flag> <number> <value>');
    expect(commandForm('git -C status log')).toBe('git <flag> <value> <value>');
  });

  test('after the first word whose role is not proven nothing is sent any more, a known flag or subcommand included', () => {
    const outbound = (command: string) => commandRequest({ command }).text;
    // Inside quotes, after an escape or an expansion: the words split on spaces are not the command's words
    expect(outbound('cargo "build status --release"')).toBe('Command: cargo <value> <value> <flag>');
    expect(outbound("KEY='x cargo test' bun test")).toBe('Command: <assign> <value> <value> <value> <value>');
    expect(outbound('cargo\\ test build')).toBe('Command: <path> <value> <value>');
    expect(outbound('cargo $(cat pin) --release')).toBe('Command: cargo <value> <value> <flag>');
    // After the end of the options, and as the value of a flag that may take one
    expect(outbound('cargo test -- --release --json')).toBe('Command: cargo test <flag> <flag> <flag>');
    expect(outbound('cargo --password --help')).toBe('Command: cargo <flag> <flag>');
    // A flag where the program should be, a new line and a space the shell does not split on
    expect(outbound('--release cargo test')).toBe('Command: <flag> <value> <value>');
    expect(outbound('cargo test\nstatus --json')).toBe('Command: cargo <value> <flag>');
    expect(outbound('cargo\u00a0test build')).toBe('Command: <value> <value>');
    // After an operand, and after a separator
    expect(outbound('cargo test mine --release')).toBe('Command: cargo test <value> <flag>');
    expect(outbound('git status; cargo test')).toBe('Command: git <value> <value> <value>');
  });

  test('a subcommand is sent only right after the program: after any flag it may be that flag’s value', () => {
    expect(commandForm('cargo --release test')).toBe('cargo --release <value>');
    expect(commandForm('npm --workspace test run')).toBe('npm --workspace <value> <value>');
    expect(commandForm('kubectl -l build get')).toBe('kubectl -l <value> <value>');
    expect(commandForm('cargo test run')).toBe('cargo test <value>');
    expect(commandForm('status cargo')).toBe('<value> <value>');
  });

  test('a name the project chose is never a subcommand, however ordinary it reads', () => {
    for (const command of [
      'make build',
      'task test',
      'just lint',
      'gradle build',
      'mvn test',
      'cmake build',
      'yarn test',
      'git build',
    ])
      expect(commandRequest({ command }).text).toBe(`Command: ${command.split(' ')[0]} <value>`);
    expect(commandForm('npm run build')).toBe('npm run <value>');
    expect(commandForm('echo --release build')).toBe('echo <flag> <value>');
    expect(commandForm('make --dry-run build')).toBe('make --dry-run <value>');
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
