import { describe, expect, test } from 'bun:test';
import { loginShell } from '../../../agent/commands/user.ts';
import { TerminalOutput } from '../../../agent/commands/terminal.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const all = async (output: TerminalOutput) => {
  const out: string[] = [];
  for await (const chunk of output) out.push(new TextDecoder().decode(chunk));
  return out;
};

describe('what a terminal prints for a link that may be slow', () => {
  test('small prints go as one, and its end ends the stream', async () => {
    const output = new TerminalOutput(() => undefined);
    output.add(bytes('a'));
    output.add(bytes('b'));
    output.end();
    output.add(bytes('late'));
    expect(await all(output)).toEqual(['ab']);
  });

  test('past the bound what waits is let go, a line stands in its place, and the screen is drawn anew once', async () => {
    let drawn = 0;
    const output = new TerminalOutput(() => {
      drawn += 1;
    });
    output.add(bytes('x'.repeat(200 * 1024)));
    output.add(bytes('y'.repeat(100 * 1024)));
    const read = output[Symbol.asyncIterator]();
    const first = new TextDecoder().decode((await read.next()).value as Uint8Array);
    expect(first).toStartWith('\r\n[part of the output was left out');
    expect(first).toEndWith('y'.repeat(100 * 1024));
    expect(first).not.toContain('x');
    expect(drawn).toBe(0);
    const next = read.next();
    await Promise.resolve();
    expect(drawn).toBe(1);
    output.add(bytes('z'));
    expect(new TextDecoder().decode((await next).value as Uint8Array)).toBe('z');
    output.end();
    expect((await read.next()).done).toBe(true);
    expect(drawn).toBe(1);
  });
});

describe('the login shell of this user, as the system writes it down', () => {
  const may = (path: string) => path !== '/gone';
  test('the first place that knows one this user may run', () => {
    expect(loginShell([() => undefined, () => '/bin/zsh\n', () => '/bin/bash'], may)).toBe('/bin/zsh');
    expect(loginShell([() => '/gone', () => '/bin/bash'], may)).toBe('/bin/bash');
  });
  test('no name without its path, and /bin/sh where nobody knows', () => {
    const throws = () => {
      throw new Error('no such file');
    };
    expect(loginShell([throws, () => 'sh -c evil'], may)).toBe('/bin/sh');
  });
  test('on this computer there is one', () => {
    expect(loginShell()).toStartWith('/');
  });
});
