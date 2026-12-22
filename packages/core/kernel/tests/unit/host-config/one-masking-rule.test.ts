/**
 * Every door that shows a configuration file's text applies the one masking rule the settings entries apply, and a text
 * made from a masked read never writes the placeholder over the real value. The doors walked here: the pure
 * `shownConfigText`, `GET /v1/config/file` and the agent's `config_read`. The write side: `PUT /v1/config/file` and
 * `config_write`. A new door that skips the rule turns the walk red.
 *
 * Fake only: every planted value is shaped like nothing real.
 */
import { describe, expect, test } from 'bun:test';
import { AgentConfigCallSchema, type AgentConfigCall } from '../../../contract/agent-config.ts';
import type { Admission } from '../../../contract/bound.ts';
import { headersFrom, queryFrom, type ApiRequest } from '../../../contract/http.ts';
import { agentConfig } from '../../../host/config/agent.ts';
import { configRoutes } from '../../../host/config/routes.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { shownConfigText } from '../../../host/config/shown-text.ts';
import { localArrival } from '../../../host/listener.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { HIDDEN, fileDef, mcpDef } from './masked-support.ts';
import { captureLog, HOME, manualClock, TEST_ETAG_KEY } from './support.ts';

const FILE = `${HOME}/config/mcp/srv.yaml`;
const PATH = 'mcp/srv.yaml';

/** The planted fake values: one per rule of the settings masking rule. */
const PLANTS = {
  first: 'Zk3pQ9vXw2LmN7rTHy8cBt4Fg6SdJ1uEaQ5wRp',
  second: 'Zk3pQ9vXw2LmN7rT',
  third: 'Hy8cBt4Fg6SdJ1uEaQ5wRpZk3pQ9vXw2LmN7rTc',
} as const;

/** One text per plant, each in a different place of the file. */
const PLANTED: Readonly<Record<keyof typeof PLANTS, string>> = {
  first: `command: srv\nnote: ${PLANTS.first}\n`,
  second: `command: srv\nenv:\n  iv: ${PLANTS.second}\n`,
  third: `command: srv\nenv:\n  ciphertext: ${PLANTS.third}\n`,
};

/** Values that must stay readable: a model name, a path, a URL with no credentials, ordinary words. */
const READABLE = [
  'claude-opus-5-5',
  '/home/someone/.config/ferretry/config/host.yaml',
  'https://example.org/docs/page',
  'ordinary words in a short note',
] as const;

const dir = () => {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    etagKey: TEST_ETAG_KEY,
    defs: [{ plugin: 'mcp', def: mcpDef }],
  });
  const gate = { judgeConfigAccess: () => ({ allowed: true }) } as unknown as Admission;
  const handlers = configRoutes({ writer: () => files.writer(), admission: () => gate, home: HOME, binary: 'fy' });
  const agent = agentConfig({
    writer: () => files.writer(),
    control: () => ({ allows: async () => true }),
    status: () => files.status(),
    home: HOME,
    binary: 'fy',
    now: () => '2026-01-01T00:00:00.000Z',
  });
  return { fs, files, handlers, agent, disk: () => fs.snapshot().get(FILE) };
};

const request = (method: string, query: readonly [string, string][] = [], body?: unknown): ApiRequest => ({
  method,
  path: '/v1/config/file',
  query: queryFrom(query),
  headers: headersFrom({}),
  arrival: localArrival(true),
  text: async () => (body === undefined ? '' : JSON.stringify(body)),
});
const call = (r: ApiRequest) => ({ request: r, params: new Map<string, string>() }) as never;
const json = (response: { body: string }) => JSON.parse(response.body) as Record<string, unknown>;

type World = ReturnType<typeof dir>;

/** A door: what it shows for a text on disk. */
interface Door {
  readonly name: string;
  readonly shows: (text: string) => Promise<string>;
}

const doors: readonly Door[] = [
  {
    name: 'the pure read mask',
    shows: async text => {
      const shown = shownConfigText(fileDef, 'servers.yaml', text, 'fy');
      return shown.kind === 'shown' ? shown.text : '';
    },
  },
  {
    name: 'GET /v1/config/file',
    shows: async text => {
      const w = dir();
      w.fs.seed(FILE, text);
      await w.files.reload();
      const answer = await w.handlers['GET /v1/config/file'](call(request('GET', [['path', PATH]])));
      return String(json(answer).text ?? '');
    },
  },
  {
    name: 'config_read',
    shows: async text => {
      const w = dir();
      w.fs.seed(FILE, text);
      await w.files.reload();
      const answer = await w.agent.run(
        AgentConfigCallSchema.parse({ tool: 'config.read', path: PATH }) as AgentConfigCall,
        { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } },
      );
      return String(answer.text);
    },
  },
];

describe('every door that shows settings text applies the settings masking rule', () => {
  for (const door of doors)
    for (const [which, text] of Object.entries(PLANTED))
      test(`${door.name} applies the settings masking rule to the ${which} text`, async () => {
        const shown = await door.shows(text);
        for (const plant of Object.values(PLANTS)) expect(shown).not.toContain(plant);
        expect(shown).toContain(HIDDEN);
      });

  for (const door of doors)
    test(`${door.name} keeps ordinary values readable`, async () => {
      const text = `command: srv\nargs:\n${READABLE.map(value => `  - ${value}\n`).join('')}`;
      const shown = await door.shows(text);
      for (const value of READABLE) expect(shown).toContain(value);
      expect(shown).not.toContain(HIDDEN);
    });
});

describe('a text made from a masked read never writes the placeholder over the real value', () => {
  const roundTrips: readonly {
    readonly name: string;
    readonly send: (w: World, text: string, etag: string) => Promise<void>;
  }[] = [
    {
      name: 'PUT /v1/config/file',
      send: async (w, text, etag) => {
        await w.handlers['PUT /v1/config/file'](call(request('PUT', [], { path: PATH, text, etag })));
      },
    },
    {
      name: 'config_write',
      send: async (w, text, etag) => {
        await w.agent.run(
          AgentConfigCallSchema.parse({ tool: 'config.write', path: PATH, text, etag }) as AgentConfigCall,
          {
            credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' },
          },
        );
      },
    },
  ];

  for (const trip of roundTrips)
    for (const [which, planted] of Object.entries(PLANTED))
      test(`${trip.name} of the masked ${which} read leaves the file as it was`, async () => {
        const w = dir();
        w.fs.seed(FILE, planted);
        await w.files.reload();
        const read = await w.handlers['GET /v1/config/file'](call(request('GET', [['path', PATH]])));
        const answer = json(read);
        const masked = String(answer.text);
        expect(masked).toContain(HIDDEN);
        await trip.send(w, masked, String(answer.etag));
        expect(w.disk()).toBe(planted);
      });
});

/** What the settings masking rule decides for ids and hashes, pinned: it is the rule's choice, not each door's. */
const IDS = [
  'd6eb30baf28ea7d65b69c3e0c0212a280ffa48ce',
  '3f2b8c1e9a7d4056b1c2e3f4a5968778899aabbccddeeff00112233445566778',
  '0b6c1a52-9f0e-4d7a-8c3b-5e2f1a9d7c40',
] as const;

describe('ids and hashes follow the one rule at every door', () => {
  for (const door of doors)
    test(`${door.name} shows an id or a hash as the settings entries do`, async () => {
      for (const id of IDS) {
        const shown = await door.shows(`command: srv\nnote: ${id}\n`);
        expect([id, shown.includes(id)]).toEqual([id, false]);
      }
    });
});
