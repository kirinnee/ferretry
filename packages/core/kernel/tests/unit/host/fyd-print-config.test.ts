import { expect, test } from 'bun:test';
import { renderSettings, resolveSettings } from '../../../host/settings.ts';

test('V-0512 --print-config names each effective value and where it came from', () => {
  // The real process, and that it creates nothing, is `tests/integration/host/fyd-command-line.test.ts`'s.
  const settings = resolveSettings({ FY_HOME: '/h/home', FY_PORT: '8000' }, { port: 9123 }, '/u');
  const out = settings.kind === 'settings' ? renderSettings(settings.settings).join('\n') : '';
  expect(out).toMatch(/home\s+\S+home\s+environment \(FY_HOME\)/);
  expect(out).toMatch(/port\s+9123\s+flag \(--port\)/);
  expect(out).toMatch(/host\s+127\.0\.0\.1\s+default/);
});

test('flag beats environment beats default, and a bad port is refused', () => {
  const env = { FY_PORT: '8000' };
  const first = resolveSettings(env, { port: 9 }, '/u');
  expect(first.kind === 'settings' && first.settings.port).toEqual({ value: 9, origin: 'flag', source: '--port' });
  const second = resolveSettings(env, {}, '/u');
  expect(second.kind === 'settings' && second.settings.port.origin).toBe('environment');
  const third = resolveSettings({}, {}, '/u');
  expect(third.kind === 'settings' && renderSettings(third.settings)[0]).toContain('/u/.ferretry');
  expect(resolveSettings({ FY_PORT: 'abc' }, {}, '/u').kind).toBe('refused');
});
