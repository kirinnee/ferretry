import { describe, it } from 'bun:test';
import should from 'should';
import { isStatusLineWords, isToolsServerWords } from '../../src/harness-process.ts';

const words = (line: string): readonly string[] => line.split(/\s+/u).filter(Boolean);

describe('isToolsServerWords', () => {
  const runs = (line: string): boolean => isToolsServerWords(words(line), 'fy', ['mcp', 'serve']);

  for (const line of [
    'fy mcp serve',
    '/nix/store/abc-ferretry/bin/fy mcp serve',
    '/nix/store/abc-ferretry/bin/.fy-wrapped mcp serve',
    '/home/user/.preview/bin/fy5 mcp serve',
    'bun /repo/packages/cli/bin/fy.ts mcp serve',
    'bun --smol run /repo/packages/cli/bin/fy.ts mcp serve',
    '/bin/bash -e /nix/store/abc-ferretry/bin/fy mcp serve',
  ])
    it(`should recognise ${line}`, () => {
      should(runs(line)).be.true();
    });

  for (const line of [
    'fy mcp servers',
    'fy mcp',
    'fy mcp ls',
    'fyi mcp serve',
    '.fyi-wrapped mcp serve',
    'a b c fy mcp serve',
    'echo fy mcp serve',
    'node build.js fy mcp serve',
    "zsh -c 'fy' mcp serve",
    'bash -lc fy mcp serve',
    '',
  ])
    it(`should refuse ${line === '' ? 'no words at all' : line}`, () => {
      should(runs(line)).be.false();
    });
});

describe('isStatusLineWords', () => {
  const runs = (line: string): boolean => isStatusLineWords(words(line), 'fy', 'statusline');
  const script = (line: string, between: string): string =>
    ['sh -c S=/stamp', 'P=$(cat; printf x)', `printf '%s' "$P" | FY_CREDENTIAL='work' ${line}`, 'exit 0'].join(between);

  for (const [name, line] of [
    ['the program itself', '/usr/bin/fy statusline --then x'],
    ['the program behind a runtime', 'bun /repo/fy.ts statusline'],
    ['the short command of a shell', "/bin/sh -c 'fy' statusline"],
    ['the whole script', script("'/usr/bin/fy' statusline", '\n')],
    ['the whole script where a list prints a line break as a question mark', script("'/usr/bin/fy' statusline", '?')],
  ] as const)
    it(`should recognise ${name}`, () => {
      should(runs(line)).be.true();
    });

  for (const [name, line] of [
    ['a call of the agent’s that names it', "zsh -c source /snapshot.sh && eval 'git push' && fy statusline"],
    ['another program', 'cat fy statusline'],
    ['another verb', 'fy status'],
    ['a shell that runs a file', 'sh fy statusline'],
  ] as const)
    it(`should refuse ${name}`, () => {
      should(runs(line)).be.false();
    });
});
