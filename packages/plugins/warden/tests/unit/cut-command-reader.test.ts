import { expect, test } from 'bun:test';
import { readCutProgram, CUT_COMMAND_READ_MS } from '../../daemon/cut-command.ts';
import { cutProgram, CUT_COMMAND_SHOWN } from '../../daemon/lib/cut-command.ts';
import { fakeKernel } from '../support/kernel.ts';

test('a program name never includes arguments, scripts, paths or substitutions', () => {
  expect(cutProgram('  bun run build\nprintf "private payload"\n')).toEqual({ program: 'bun' });
  expect(cutProgram('make')).toEqual({ program: 'make' });
  for (const command of [
    '',
    '  ',
    '/home/private/script.sh',
    'TOKEN=value bun',
    '$(private)',
    'bun;private',
    'x'.repeat(CUT_COMMAND_SHOWN + 1),
  ])
    expect(cutProgram(command)).toBeUndefined();
});

test('the optional pending-tool read times out and releases a wave even if it never settles', async () => {
  const { kernel, clock } = fakeKernel();
  const read = readCutProgram({ pendingToolUse: async () => await new Promise<never>(() => {}) }, kernel, 'dead');
  await clock.advance(CUT_COMMAND_READ_MS);
  expect(await read).toBeUndefined();
});

test('absent, rejected and non-shell pending reads omit the note; only a masked plain program is retained', async () => {
  const { kernel } = fakeKernel();
  expect(await readCutProgram({}, kernel, 'dead')).toBeUndefined();
  expect(
    await readCutProgram(
      {
        pendingToolUse: async () => {
          throw new Error('unavailable');
        },
      },
      kernel,
      'dead',
    ),
  ).toBeUndefined();
  expect(
    await readCutProgram(
      { pendingToolUse: async () => ({ toolUseId: 'read', tool: 'Read', input: { command: 'private' } }) },
      kernel,
      'dead',
    ),
  ).toBeUndefined();
  expect(
    await readCutProgram(
      {
        pendingToolUse: async () => ({
          toolUseId: 'shell',
          tool: 'Bash',
          input: { command: 'bun run build --token private' },
        }),
      },
      kernel,
      'dead',
    ),
  ).toEqual({ program: 'bun' });
});
