import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { EveningSignInsView } from '../../../app/views/evening-sign-ins.tsx';

test('shows every affected row with a Sign in deep link to the one list, safely escaped', () => {
  const html = renderToStaticMarkup(
    <EveningSignInsView
      value={{
        daemon: 'machine/one',
        context: JSON.stringify({
          day: '2026-12-17',
          timeZone: 'America/Los_Angeles',
          sent: false,
          rows: ['aws · work', '<tool>'].map(id => ({
            id,
            name: id,
            expiresAt: '2026-12-18T10:10:00Z',
            ends: '2:10 AM',
          })),
        }),
      }}
    />,
  );
  expect(html).toContain('aws · work');
  expect(html).toContain('&lt;tool&gt;');
  expect(html).toContain('ends 2:10 AM');
  expect(html.match(/>Sign in<\/a>/gu)).toHaveLength(2);
  expect(html).toContain('/d/machine%2Fone/settings/mcp/sign-ins#sign-in-aws%20%C2%B7%20work');
});

test('a tool row opens Project tools, never the MCP-only Sign-ins view, and a check that could not be read says so', () => {
  const html = renderToStaticMarkup(
    <EveningSignInsView
      value={{
        daemon: 'm',
        context: JSON.stringify({
          day: '2026-12-17',
          timeZone: 'America/Los_Angeles',
          sent: false,
          rows: [
            { id: 'p/aws/work', name: 'aws · work', kind: 'tool', expiresAt: '2026-12-18T10:10:00Z', ends: '2:10 AM' },
            { id: 'p/argo/ci', name: 'argo · ci', kind: 'tool', unreadable: true },
            { id: 'github', name: 'github', expiresAt: '2026-12-18T10:10:00Z', ends: '2:10 AM' },
          ],
        }),
      }}
    />,
  );
  expect(html.match(/href="\/d\/m\/settings\/tools"/gu)).toHaveLength(2);
  expect(html.match(/>Open Project tools<\/a>/gu)).toHaveLength(2);
  expect(html.match(/>Sign in<\/a>/gu)).toHaveLength(1);
  expect(html).toContain('/d/m/settings/mcp/sign-ins#sign-in-github');
  expect(html).not.toContain('sign-in-p%2Faws');
  expect(html).toContain('could not read time left');
  expect(html).toContain('ends 2:10 AM');
});

test('a malformed ask does not draw invented sign-in actions', () => {
  expect(renderToStaticMarkup(<EveningSignInsView value={{}} />)).toBe('');
  expect(renderToStaticMarkup(<EveningSignInsView value={{ daemon: 'm', context: 'not JSON' }} />)).toContain(
    'could not be read',
  );
  expect(renderToStaticMarkup(<EveningSignInsView value={{ daemon: 'm', context: '{}' }} />)).not.toContain('<a');
});
