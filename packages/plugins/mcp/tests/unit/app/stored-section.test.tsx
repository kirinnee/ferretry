/** Settings › MCP servers, the "Stored, not on" block: turn on, turn off, and the link that names a server. */
import { afterEach, describe, expect, it } from 'bun:test';
import { type Mounted, must } from '@ferretry/app/testing';
import { McpSettings } from '../../../app/views/servers-settings.tsx';
import { linkSentence, storedRuns, storedVariables, turnedOnSentence } from '../../../app/lib/stored-model.ts';
import type { McpStoredServer } from '../../../contract/stored.ts';
import { type Answers, type Call, MCP, NOW, RUNTIMES, scriptedClient } from './mcp-fixtures.ts';
import { click, mountSettled, text } from './mcp-view-support.tsx';

const ETAG = 'a'.repeat(64);
const server = (name: string, extra: Partial<McpStoredServer> = {}): McpStoredServer => ({
  name,
  etag: ETAG,
  command: 'npx',
  args: ['acme-server', '--port', '8080'],
  env: [{ name: 'ACME_TOKEN' }],
  headers: [],
  everywhere: false,
  profiles: [],
  ...extra,
});
const listed = (servers: McpStoredServer[], extra: Record<string, unknown> = {}) => ({
  servers,
  profiles: ['work'],
  runtimes: true,
  ...extra,
});

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settings = async (stored: unknown, answers: Answers = {}, linkedStored?: string) => {
  const calls: Call[] = [];
  const client = scriptedClient(
    {
      'GET /v1/mcp': MCP,
      'GET /v1/runtimes': RUNTIMES,
      'GET /v1/mcp/auth': { connections: [] },
      'GET /v1/grants': { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] },
      'GET /v1/mcp/trust': { items: [] },
      'GET /v1/mcp/stored': stored,
      ...answers,
    },
    calls,
  );
  mounted = await mountSettled(
    <McpSettings client={client} now={() => NOW} {...(linkedStored === undefined ? {} : { linkedStored })} />,
  );
  return { root: mounted.container, calls };
};

const uses = (calls: Call[]) => calls.filter(call => call.route === 'POST /v1/mcp/stored/:name/use');

describe('Stored, not on', () => {
  it('lists only what is not on, with where it came from, and shows the command only once asked', async () => {
    const { root } = await settings(
      listed([server('acme', { origin: 'Team tools\u202e' }), server('busy', { everywhere: true })]),
    );
    expect(
      [...root.querySelectorAll('[data-mcp-stored-row]')].map(row => row.getAttribute('data-mcp-stored-row')),
    ).toEqual(['acme']);
    expect(text(root, '[data-mcp-stored-row="acme"]')).toContain('Team tools');
    expect(text(root, '[data-mcp-stored-row="acme"]')).not.toContain('\u202e');
    expect(root.querySelector('[data-mcp-stored-row="acme"] code')).toBeNull();
    await click(root, '[data-mcp-turn-on="acme"]');
    const shown = text(root, '[data-mcp-stored-row="acme"]');
    expect(shown).toContain('npx acme-server --port 8080');
    expect(shown).toContain('ACME_TOKEN (kept secret)');
  });

  it('turns one on for every ferret with the digest it was shown under, and says when', async () => {
    const { root, calls } = await settings(listed([server('acme')]), {
      'POST /v1/mcp/stored/:name/use': { name: 'acme', everywhere: true, profiles: [], held: [] },
    });
    await click(root, '[data-mcp-turn-on="acme"]');
    await click(root, '[data-mcp-stored-row="acme"] .fy-mcp-stored-acts button');
    expect(uses(calls)[0]).toMatchObject({ params: { name: 'acme' }, body: { etag: ETAG, everywhere: true } });
    expect(text(root, '[data-mcp-stored] [role="status"]')).toBe(
      'acme is on for every ferret. Running ferrets get it at their next start.',
    );
  });

  it('waits for a profile before the button works', async () => {
    const { root, calls } = await settings(listed([server('acme')]), {
      'POST /v1/mcp/stored/:name/use': { name: 'acme', everywhere: false, profiles: ['work'], held: [] },
    });
    await click(root, '[data-mcp-turn-on="acme"]');
    const some = [...root.querySelectorAll<HTMLElement>('[data-mcp-stored-row="acme"] [role="radio"], button')].find(
      node => node.textContent === 'Some profiles',
    );
    must(some, 'the Some profiles choice').setAttribute('data-some', '');
    await click(root, '[data-some]');
    const act = () => must(root.querySelector<HTMLButtonElement>('.fy-mcp-stored-acts button'), 'the act');
    expect(act().textContent).toBe('Pick a profile');
    expect(act().disabled).toBe(true);
    await click(root, '.fy-mcp-stored-profile input');
    await click(root, '.fy-mcp-stored-acts button');
    expect(uses(calls)[0]).toMatchObject({ body: { etag: ETAG, profiles: ['work'] } });
  });

  it('says why a changed server was refused and reads the list again', async () => {
    const { root, calls } = await settings(listed([server('acme')]), {
      'POST /v1/mcp/stored/:name/use': new Error('This changed since you looked. Read the list again.'),
    });
    await click(root, '[data-mcp-turn-on="acme"]');
    await click(root, '.fy-mcp-stored-acts button');
    expect(text(root, '[data-mcp-stored-row="acme"] [role="alert"]')).toBe(
      'This changed since you looked. Read the list again.',
    );
    expect(calls.filter(call => call.route === 'GET /v1/mcp/stored').length).toBeGreaterThan(1);
  });

  it('draws no button for a device that may not change the fleet, and says so', async () => {
    const { root } = await settings(listed([server('acme')], { runtimes: false }), {
      'GET /v1/grants': { capabilities: [{ capability: 'fleet', configure: false, configureRefusal: 'not-granted' }] },
    });
    expect(root.querySelector('[data-mcp-turn-on]')).toBeNull();
    expect(text(root, '[data-mcp-stored]')).toContain('This device may not turn servers on or off.');
    expect(text(root, '[data-mcp-stored]')).toContain('Runtimes is off');
  });

  it('is not drawn when nothing waits', async () => {
    const { root } = await settings(listed([]));
    expect(root.querySelector('[data-mcp-stored]')).toBeNull();
  });

  it('marks the row a link names and opens nothing', async () => {
    const { root } = await settings(listed([server('acme'), server('web')]), {}, 'web');
    expect(root.querySelector('[data-mcp-stored-row="web"]')?.hasAttribute('data-linked')).toBe(true);
    expect(root.querySelector('[data-mcp-stored-row="acme"]')?.hasAttribute('data-linked')).toBe(false);
    expect(root.querySelector('[data-mcp-stored] code')).toBeNull();
  });

  it('says it when a link names a server that is not waiting', async () => {
    const { root } = await settings(listed([]), {}, 'gone');
    expect(text(root, '[data-mcp-stored]')).toBe('There is no stored server named gone.');
    expect(linkSentence('busy', [server('busy', { everywhere: true })])).toBe('busy is already on.');
  });

  it('says it when the list cannot be read', async () => {
    const { root } = await settings(new Error('No answer.'));
    expect(root.textContent).toContain('Stored servers could not be read: No answer.');
  });

  it('turns off a server that is on from its row below', async () => {
    const named = MCP.servers.find(entry => entry.scope === 'component');
    const name = must(named?.name, 'a component server in the fixture');
    const { root, calls } = await settings(listed([server(name, { everywhere: true })]), {
      'POST /v1/mcp/stored/:name/use': { name, everywhere: false, profiles: [], held: [] },
    });
    await click(root, `[data-mcp-turn-off="${name}"]`);
    expect(uses(calls)[0]).toMatchObject({ params: { name }, body: { etag: ETAG, off: true } });
    expect(text(root, '[data-mcp-stored]')).toBe(`${name} is off. Running ferrets keep it until their next start.`);
  });

  it('names the server and counts the profiles', () => {
    const used = (profiles: string[]) => ({ name: 'acme', everywhere: false, profiles, held: [] });
    expect(turnedOnSentence(used(['work']))).toBe('acme is on for work. Running ferrets get it at their next start.');
    expect(turnedOnSentence(used(['work', 'home']))).toBe(
      'acme is on for 2 profiles. Running ferrets get it at their next start.',
    );
  });

  it('words a server the way the setup page does', () => {
    expect(storedRuns(server('web', { url: 'https://mcp.example.test/sse' }))).toBe('https://mcp.example.test/sse');
    expect(storedVariables(server('acme', { env: [{ name: 'A', value: '1' }], headers: ['Authorization'] }))).toEqual([
      'A=1',
      'header Authorization (kept secret)',
    ]);
  });
});
