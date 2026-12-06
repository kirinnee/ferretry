/**
 * A `relay` setting left in v4's `config/daemon.json` is ignored by 5.0 (the switch is `config/connections.yaml`), so it is
 * SAID: one warning in `config check` and one boot line, never with the value (a relay address can be private).
 */
import { describe, expect, test } from 'bun:test';
import { configHarness } from './support.ts';

const PRIVATE = 'https://relay.private.example';
const SAYS = 'holds a relay setting 5.0 ignores; the switch is config/connections.yaml';

async function issuesFor(text: string | undefined) {
  const h = configHarness();
  if (text !== undefined) h.fs.seed(h.path('daemon.json'), text);
  await h.files.reload();
  return { issues: h.files.status().issues, lines: h.log.lines };
}

describe('a leftover relay setting in config/daemon.json', () => {
  test.each([
    ['a relay block', `{"relay":{"url":"${PRIVATE}","enabled":true}}`],
    ['a relay list', `{"relay":[{"url":"${PRIVATE}"}]}`],
  ])('%s is one warning and one boot line, never with its value', async (_name, text) => {
    const { issues, lines } = await issuesFor(text);
    expect(issues).toEqual([
      {
        path: 'daemon.json',
        severity: 'warning',
        message: SAYS,
        fix: 'set the relay in config/connections.yaml (fy config guide), then remove the "relay" entry from config/daemon.json',
      },
    ]);
    expect(lines.filter(line => line.includes('daemon.json'))).toEqual([`warn config daemon.json: ${SAYS}`]);
    expect(JSON.stringify(issues) + lines.join('\n')).not.toContain(PRIVATE);
  });

  test.each([
    ['no file', undefined],
    ['an empty mapping', '{}'],
    ['other keys only', '{"terminals":{"shell":"/bin/zsh"}}'],
    ['a relay set to nothing', '{"relay":null}'],
    ['not JSON', `relay: ${PRIVATE}`],
    ['broken JSON', '{"relay":'],
    ['a list', '[{"relay":1}]'],
    ['a bare string', '"relay"'],
    ['past the size cap', `{"relay":{},"pad":"${'x'.repeat(300_000)}"}`],
  ])('%s says nothing', async (_name, text) => {
    const { issues, lines } = await issuesFor(text);
    expect(issues).toEqual([]);
    expect(lines.some(line => line.includes('daemon.json'))).toBe(false);
  });
});

describe('the boot notice level', () => {
  test('at --log-level warn the notice shows exactly once, and a reload does not repeat it', async () => {
    const h = configHarness();
    h.fs.seed(h.path('daemon.json'), `{"relay":{"url":"${PRIVATE}"}}`);
    await h.files.reload();
    await h.files.reload();
    const shown = h.log.lines.filter(line => line.startsWith('warn ') && line.includes('daemon.json'));
    expect(shown).toEqual([`warn config daemon.json: ${SAYS}`]);
    expect(h.log.lines.some(line => line.startsWith('info ') && line.includes('daemon.json'))).toBe(false);
  });
});
