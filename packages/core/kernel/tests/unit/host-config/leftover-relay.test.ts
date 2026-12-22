/** An ignored JSON document never exposes its private relay address in config issues or logs. */
import { describe, expect, test } from 'bun:test';
import { configHarness } from './support.ts';

const PRIVATE = 'https://relay.private.example';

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
  ])('%s is ignored without exposing its value', async (_name, text) => {
    const { issues, lines } = await issuesFor(text);
    expect(issues).toEqual([]);
    expect(lines.some(line => line.includes('daemon.json'))).toBe(false);
    expect(JSON.stringify(issues) + lines.join('\n')).not.toContain(PRIVATE);
  });
});
