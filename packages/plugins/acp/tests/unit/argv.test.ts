import { describe, expect, test } from 'bun:test';
import { refusedArgv } from '../../daemon/lib/argv.ts';

/** The runner's closed guard: a harness can never make an agent serve, bind a port or run headless through it. */
describe('the argv guard', () => {
  const ENV = ['env', '-u', 'OTHER_KEY', '/node/bin/node', '/agent/entry.js'];

  test('an stdio ACP command passes', () => {
    expect(refusedArgv([...ENV, '--profile', 'acp'])).toBeUndefined();
    expect(refusedArgv(['env', 'agent', 'acp'])).toBeUndefined();
  });

  test.each(['web', 'headless', 'sdk', 'serve', 'server', 'WEB'])('the word %s is refused', word => {
    expect(refusedArgv([...ENV, word])).toContain('serving mode');
    expect(refusedArgv([...ENV, '--profile', 'acp', word])).toContain('serving mode');
  });

  test.each([
    '--host',
    '--host=0.0.0.0',
    '--port',
    '--port=8080',
    '--public-url',
    '--public-url=https://x',
    '--trusted-host',
    '--tls-cert',
    '--tls-key=/k',
    '--listen',
    '--bind=0.0.0.0',
    '--http',
    '--web',
    '--headless',
    '--sdk',
    '--server',
    '--serve',
  ])('the flag %s is refused', flag => {
    expect(refusedArgv([...ENV, flag])).toContain('listener flag');
  });

  test('a value that merely contains a word is not a mode', () => {
    expect(refusedArgv([...ENV, '--model', 'webster', '--profile', 'acp'])).toBeUndefined();
  });

  test('an empty command is refused', () => {
    expect(refusedArgv([])).toBe('the agent command is empty');
  });
});
