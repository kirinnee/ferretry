import { expect, test } from 'bun:test';
import pkg from '../../../package.json' with { type: 'json' };
import { answerArguments, EXIT_USAGE, type ArgumentAnswer } from '../../../host/arguments.ts';
import { renderSettings, resolveSettings } from '../../../host/settings.ts';

/**
 * `fyd` answers its command line BEFORE anything with a side effect: `--version` and `--help` touch nothing, an unknown
 * argument is refused 64 with the usage, and a mode this daemon does not serve yet is refused, never ignored. Here the
 * answer is asked of the parser `fyd` calls first (nothing is started); that a real `fyd` creates no home is
 * `tests/integration/host/fyd-command-line.test.ts`'s.
 */
const usage = { daemonName: 'fyd', clientName: 'fy', version: pkg.version };
const ask = (...argv: string[]): ArgumentAnswer => answerArguments(argv, usage);

test('V-0513 fyd --version prints the version and exits 0', () => {
  expect(ask('--version')).toEqual({ kind: 'print', text: pkg.version, exitCode: 0 });
  expect(pkg.version).toMatch(/^\d+\.\d+\.\d+/);
});

test('V-0508 fyd --help prints the usage and exits 0', () => {
  const answer = ask('--help');
  expect(answer.kind).toBe('print');
  expect(answer.kind === 'print' && answer.exitCode).toBe(0);
  expect(answer.kind === 'print' && answer.text).toContain('Exit codes:');
});

test('an unknown argument is refused 64 with the usage, before boot', () => {
  const answer = ask('--bogus');
  expect(answer.kind).toBe('refuse');
  expect(answer.kind === 'refuse' && answer.exitCode).toBe(EXIT_USAGE);
  expect(answer.kind === 'refuse' && answer.text).toContain('is not an option this daemon has');
});

test('V-0511 --port sets the port for one run, and a value that is not a port number is refused 64', () => {
  const ok = ask('--print-config', '--port', '9123');
  expect(ok.kind).toBe('print-config');
  const settings = ok.kind === 'print-config' ? resolveSettings({}, ok.overrides, '/u') : undefined;
  expect(settings?.kind).toBe('settings');
  expect(settings?.kind === 'settings' && renderSettings(settings.settings).join('\n')).toMatch(
    /port\s+9123\s+flag \(--port\)/,
  );
  for (const bad of ['abc', '0', '70000']) {
    const refused = ask('--print-config', '--port', bad);
    expect(refused.kind).toBe('refuse');
    expect(refused.kind === 'refuse' && refused.exitCode).toBe(EXIT_USAGE);
    expect(refused.kind === 'refuse' && refused.text).toContain('is not a port number');
  }
});
