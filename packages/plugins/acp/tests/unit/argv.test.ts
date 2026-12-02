import { describe, expect, test } from 'bun:test';
import { isSettableName, refusedArgv } from '../../daemon/lib/argv.ts';

/** The runner's closed launch guard: only an exact known shape starts; everything else is refused by default. */
describe('the launch guard (an allowlist)', () => {
  const NODE = ['/node/bin/node', '/agent/entry.js'];
  const TRUSTED = new Set([...NODE, '/usr/bin/agent', '/opt/webster/node', '/opt/webster/headless.js']);
  const REFUSED = 'the agent command is not a known ACP launch shape';

  test('the known shapes pass, with any unsets in front', () => {
    expect(refusedArgv(['env', ...NODE, '--profile', 'acp'], TRUSTED)).toBeUndefined();
    expect(
      refusedArgv(['env', '-u', 'OTHER_KEY', '-u', 'ANOTHER', ...NODE, '--profile', 'acp'], TRUSTED),
    ).toBeUndefined();
    expect(refusedArgv(['env', '/usr/bin/agent', 'acp'], TRUSTED)).toBeUndefined();
  });

  test.each([
    ['a serving word', ['env', ...NODE, '--profile', 'acp', 'web']],
    ['a serving word in place of the tail', ['env', ...NODE, 'web']],
    ['a listener flag after the tail', ['env', ...NODE, '--profile', 'acp', '--port=8080']],
    ['a listener flag in place of the tail', ['env', ...NODE, '--host', '0.0.0.0']],
    ['a flag the old block list never named', ['env', ...NODE, '--profile', 'acp', '--inspect=0.0.0.0:9229']],
    ['a spelling nobody listed', ['env', ...NODE, '--profile', 'acp', '--address', '0.0.0.0']],
    ['the tail with another value', ['env', ...NODE, '--profile', 'other']],
    ['the tail twice', ['env', ...NODE, '--profile', 'acp', '--profile', 'acp']],
    ['no tail at all', ['env', ...NODE]],
    ['a relative program', ['env', 'node', 'entry.js', '--profile', 'acp']],
    ['three programs', ['env', ...NODE, '/extra/path', '--profile', 'acp']],
    ['a one-program shape with two programs', ['env', ...NODE, 'acp']],
    ['an env assignment', ['env', 'PORT=80', ...NODE, '--profile', 'acp']],
    ['an env option that runs a shell', ['env', '-S', 'sh -c x', ...NODE, '--profile', 'acp']],
    ['an unset naming no variable', ['env', '-u', '--bad', ...NODE, '--profile', 'acp']],
    ['an unset with no name', ['env', '-u']],
    ['a program that is not env', ['sh', '-c', 'true']],
  ])('%s is refused', (_name, command) => {
    expect(refusedArgv(command, TRUSTED)).toBeDefined();
  });

  test('a refusal says it is not a known shape, and an empty command says it is empty', () => {
    expect(refusedArgv(['env', ...NODE, 'web'], TRUSTED)).toBe(REFUSED);
    expect(refusedArgv([], TRUSTED)).toBe('the agent command is empty');
  });

  test('a value that merely contains a word is a path, not a mode', () => {
    expect(
      refusedArgv(['env', '/opt/webster/node', '/opt/webster/headless.js', '--profile', 'acp'], TRUSTED),
    ).toBeUndefined();
  });

  /** Sol r2 #1: a shape filled with a path no harness registered would run whatever that path is, listener flags and all. */
  test('an absolute program nobody registered is refused whatever the rest looks like', () => {
    const UNREGISTERED = 'the agent command names an executable no harness registered';
    expect(refusedArgv(['env', '/tmp/any/listener', 'acp'], TRUSTED)).toBe(UNREGISTERED);
    expect(refusedArgv(['env', ...NODE, '--profile', 'acp'], new Set())).toBe(UNREGISTERED);
    expect(refusedArgv(['env', '/node/bin/node', '/other/entry.js', '--profile', 'acp'], TRUSTED)).toBe(UNREGISTERED);
    // The exact string only: a spelling of a registered path is another path.
    expect(refusedArgv(['env', '/usr/bin/../bin/agent', 'acp'], TRUSTED)).toBe(UNREGISTERED);
    expect(refusedArgv(['env', '/usr/bin/agent', 'acp'], TRUSTED)).toBeUndefined();
  });
});

describe('variables a command may set', () => {
  const NODE = ['/node/bin/node', '/agent/entry.js'];
  const TRUSTED = new Set(NODE);
  const SETTABLE = new Set(['AGENT_HOME', 'AGENT_MODE', 'NODE_OPTIONS']);

  test('a registered name passes, among unsets, before the programs', () => {
    expect(
      refusedArgv(
        ['env', '-u', 'X', 'AGENT_HOME=/h', 'AGENT_MODE=off', '-u', 'Y', ...NODE, '--profile', 'acp'],
        TRUSTED,
        undefined,
        SETTABLE,
      ),
    ).toBeUndefined();
  });

  test.each([
    ['a name nobody registered', 'OTHER=1'],
    ['a name that loads code, even if somebody registered it', 'NODE_OPTIONS=--inspect'],
  ])('%s is refused', (_name, assignment) => {
    expect(refusedArgv(['env', assignment, ...NODE, '--profile', 'acp'], TRUSTED, undefined, SETTABLE)).toBe(
      'the agent command sets a variable no harness registered',
    );
  });

  test('an assignment is refused when no name was registered at all', () => {
    expect(refusedArgv(['env', 'AGENT_HOME=/h', ...NODE, '--profile', 'acp'], TRUSTED)).toContain(
      'no harness registered',
    );
  });

  test.each([
    'PATH',
    'NODE_OPTIONS',
    'NODE_PATH',
    'NPM_CONFIG_X',
    'BUN_INSPECT',
    'LD_PRELOAD',
    'DYLD_X',
    'ELECTRON_RUN',
    'PYTHONPATH',
    'BASH_ENV',
    'IFS',
    '1BAD',
    'a-b',
    '',
  ])('%j is not a name a harness may register', name => {
    expect(isSettableName(name)).toBe(false);
  });

  test.each(['AGENT_HOME', 'HOME', 'XDG_CONFIG_HOME', 'DSH_HOME', 'TMPDIR'])('%s is', name => {
    expect(isSettableName(name)).toBe(true);
  });
});
