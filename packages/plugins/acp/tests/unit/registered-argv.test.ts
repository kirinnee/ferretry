import { expect, test } from 'bun:test';
import { refusedRegisteredArgv } from '../../daemon/lib/registered-argv.ts';

const argv = ['/opt/agent', '/opt/entry', '--stdio'];
const settable = new Set(['HOME', 'NODE_OPTIONS']);

test('an exact registry command keeps the env variable guard and accepts no other words', () => {
  expect(refusedRegisteredArgv(['env', '-u', 'OLD', 'HOME=/private', ...argv], argv, settable)).toBeUndefined();
  expect(refusedRegisteredArgv(['env', ...argv], argv, settable)).toBeUndefined();
  for (const command of [
    [],
    ['sh', ...argv],
    ['env', '-u'],
    ['env', '-u', 'bad-name', ...argv],
    ['env', 'NODE_OPTIONS=--inspect', ...argv],
    ['env', 'OTHER=value', ...argv],
    ['env', 'HOME=bad\nvalue', ...argv],
    ['env', ...argv, '--extra'],
    ['env', '/other', ...argv.slice(1)],
  ])
    expect(refusedRegisteredArgv(command, argv, settable)).toBeDefined();
});
