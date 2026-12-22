import { expect, test } from 'bun:test';
import { answerArguments } from '../../../host/arguments.ts';
import type { LogRecord } from '../../../host/log.ts';
import { filterByLevel, renderSettings, resolveSettings } from '../../../host/settings.ts';

const record = (level: LogRecord['level']): LogRecord => ({ level, scope: 'kernel', message: level });

test('V-0509 --host replaces the default bind host for one run and says so in --print-config', () => {
  const settings = resolveSettings({}, { host: '0.0.0.0' }, '/u');
  expect(settings.kind === 'settings' && settings.settings.host).toEqual({
    value: '0.0.0.0',
    origin: 'flag',
    source: '--host',
  });
  // What the real `fyd --print-config --host` prints is `tests/integration/host/fyd-command-line.test.ts`'s.
  expect(settings.kind === 'settings' && renderSettings(settings.settings).join('\n')).toMatch(
    /host\s+0\.0\.0\.0\s+flag \(--host\)/,
  );
});

test('V-0510 --log-level drops records below it; debug selects the same records as info', () => {
  const seen: string[] = [];
  const warn = filterByLevel(r => void seen.push(r.level), 'warn');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) warn(record(level));
  expect(seen).toEqual(['warn', 'error']);
  const kept: string[] = [];
  const debug = filterByLevel(r => void kept.push(r.level), 'debug');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) debug(record(level));
  expect(kept).toEqual(['debug', 'info', 'warn', 'error']);
  const same: string[] = [];
  const info = filterByLevel(r => void same.push(r.level), 'info');
  for (const level of ['debug', 'info', 'warn', 'error'] as const) info(record(level));
  expect(same).toEqual(['debug', 'info', 'warn', 'error']);
});

test('V-0507 --config is read as an override that fyd then refuses by name (the refusal itself is the real process)', () => {
  const usage = { daemonName: 'fyd', clientName: 'fy', version: '5.0.0' };
  expect(answerArguments(['--config', '/nonexistent/daemon.json'], usage)).toEqual({
    kind: 'boot',
    overrides: { configFile: '/nonexistent/daemon.json' },
  });
});
