/**
 * The doors that show a configuration file's text apply the one masking rule the settings entries apply, and a text
 * made from a masked read never writes the placeholder over the real value. The doors walked here are THREE, listed by
 * hand in `doors`: the pure `shownConfigText`, `GET /v1/config/file` and the agent's `config_read` (the last two ask the
 * first). The write side: `PUT /v1/config/file` and `config_write`. A door added later is NOT found by this file: it
 * has to be added to `doors` by hand.
 *
 * Open gaps, the same as before this change and not tested as fixed: a key-like run in a comment, in a mapping KEY or in a
 * file that does not parse is still shown, and a sealed field's value written as a block scalar or as `{value: …}` too.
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
import { HIDDEN, fileDef, mcpDef, openDef } from './masked-support.ts';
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

/** Values that must stay readable at the config doors: a model name, a path, a URL with no credentials, ordinary words, a dashed name of words, a store path, a bare hash. */
const READABLE = [
  'claude-opus-5-5',
  '/home/someone/.config/ferretry/config/host.yaml',
  'https://example.org/docs/page',
  'ordinary words in a short note',
  'review-loop-manager-for-large-pull-requests',
  '/nix/store/0b6c1a529f0e4d7a8c3b5e2f1a9d7c40-claude-code-2.1.0/bin/claude',
  'd6eb30baf28ea7d65b69c3e0c0212a280ffa48ce',
  '3f2b8c1e9a7d4056b1c2e3f4a5968778899aabbccddeeff00112233445566778',
  'see commit d6eb30baf28ea7d65b69c3e0c0212a280ffa48ce for details',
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
  /** What a door says to a text: refused (and the disk untouched) or not. */
  const roundTrips: readonly {
    readonly name: string;
    readonly refuses: (w: World, text: string, etag: string) => Promise<boolean>;
  }[] = [
    {
      name: 'PUT /v1/config/file',
      refuses: async (w, text, etag) =>
        (await w.handlers['PUT /v1/config/file'](call(request('PUT', [], { path: PATH, text, etag })))).status === 422,
    },
    {
      name: 'config_write',
      refuses: async (w, text, etag) =>
        String(
          (
            await w.agent.run(
              AgentConfigCallSchema.parse({ tool: 'config.write', path: PATH, text, etag }) as AgentConfigCall,
              { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } },
            )
          ).summary,
        ).startsWith('Nothing was written'),
    },
  ];

  /** Each text a person makes from the masked read: as read, or with another line edited. */
  const made: Readonly<Record<string, (masked: string) => string>> = {
    'as it was read': masked => masked,
    'with another line edited': masked => masked.replace('command: srv', 'command: srv2'),
  };

  const planted: Readonly<Record<string, string>> = {
    ...PLANTED,
    'a list item': `command: srv\nargs:\n  - ${PLANTS.first}\n`,
  };

  for (const trip of roundTrips)
    for (const [which, text] of Object.entries(planted))
      for (const [how, edit] of Object.entries(made))
        test(`${trip.name} of the masked ${which} read ${how} is refused and leaves the file as it was`, async () => {
          const w = dir();
          w.fs.seed(FILE, text);
          await w.files.reload();
          const read = json(await w.handlers['GET /v1/config/file'](call(request('GET', [['path', PATH]]))));
          const masked = String(read.text);
          expect(masked).toContain(HIDDEN);
          expect(await trip.refuses(w, edit(masked), String(read.etag))).toBe(true);
          expect(w.disk()).toBe(text);
        });
});

/** What the settings rule decides for ids: a UUID and an id that holds one stay hidden; a bare hash is readable here. */
const HIDDEN_IDS = ['0b6c1a52-9f0e-4d7a-8c3b-5e2f1a9d7c40', 'fy_daemon_0b6c1a529f0e4d7a8c3b5e2f'] as const;

describe('ids follow the one rule at the doors', () => {
  for (const door of doors) {
    test(`${door.name} hides a UUID and an id that holds one`, async () => {
      for (const id of HIDDEN_IDS) {
        const shown = await door.shows(`command: srv\nnote: ${id}\n`);
        expect([id, shown.includes(id)]).toEqual([id, false]);
      }
    });

    test(`${door.name} cuts only the run in a text with blanks`, async () => {
      const shown = await door.shows(`command: srv\nnote: use ${HIDDEN_IDS[0]} as the id of this file\n`);
      expect(shown).toContain(`note: use ${HIDDEN} as the id of this file`);
    });
  }
});

describe('a cut value still written elsewhere withholds the file (the net under the mask)', () => {
  const ID = '0b6c1a52-9f0e-4d7a-8c3b-5e2f1a9d7c40';
  const V = PLANTS.second;
  const R = PLANTS.first;
  /** 30 characters: shorter than a key-like run, longer than the part a net needs to find. */
  const L = 'Tq8Wd3Yx6Kb1Vn5Gs9Jf2Mh7Rc4Pz0';
  const quoted = (text: string): string => JSON.stringify(text);
  /** A value with no blank in it that the mask cuts whole: a URL with a password and an id in its path. */
  const url = `https://user:${V}@example.org/${ID}`;
  const cases: Readonly<Record<string, string>> = {
    // The cut value is also written elsewhere, and what the mask cut it from is cut whole: only the cutter's own part is left to search.
    'a comment holds it': `# kept: ${V}\ncommand: srv\nurl: ${url}\n`,
    'another key holds it': `command: srv\nurl: ${url}\nnote: https://example.org/${V}\n`,
    'a list item holds it': `args:\n  - ${url}\n  - ${V}\n`,
    // A part of 30 characters stays readable once the run in the text with blanks is cut: the net still sees it whole.
    'a flag value is repeated in a text with blanks': `note: srv --token ${L}.${R}\nother: ${quoted(`use ${L}.${R} here`)}\n`,
    'a password with a blank is repeated': `env:\n  DB_PASSWORD: ${quoted(`${L.slice(0, 20)} ${R}`)}\nother: ${quoted(`it is ${L.slice(0, 20)} ${R} ok`)}\n`,
    'a URL password is repeated': `url: ${quoted(`https://u:${L}.${R}@example.org/x`)}\nother: ${quoted(`use ${L}.${R} here`)}\n`,
    'a list flag value is repeated': `args: [--token, ${L}.${R}]\nother: ${quoted(`use ${L}.${R} here`)}\n`,
    // Only the second net can see this one: the cutter cut nothing, the one predicate cut the run, and the comment holds it.
    'only the comment holds a run the predicate cut': `note: ${R} # ${R}\n`,
    // A value the write rule still calls a raw flag secret after the one predicate cut the run in it.
    'a glued value is cut short': `note: ${quoted(`srv API_KEY=a,Qx7!${R} x`)}\n`,
    'a value with a low-entropy part is cut short': `note: ${quoted(`srv API_KEY=a,hunterhunter22,${R} x`)}\n`,
  };
  for (const [which, text] of Object.entries(cases))
    test(`the mask withholds the file when ${which}`, () => {
      const result = shownConfigText(openDef, 'open.yaml', text, 'fy');
      expect([which, result]).toEqual([which, { kind: 'withheld', reason: 'unmaskable' }]);
    });
});

describe('a text with blanks that the rule hides for more than its run is hidden whole', () => {
  test('a private key block with a blank and a short piece beside the run shows none of it', () => {
    const block = '-----BEGIN PRIVATE KEY-----';
    const piece = 'Qx7mK2pL9';
    const result = shownConfigText(
      openDef,
      'open.yaml',
      `note: ${JSON.stringify(`${block} ${PLANTS.first} ${piece}`)}\n`,
      'fy',
    );
    expect(result.kind).toBe('shown');
    if (result.kind === 'shown') {
      expect(result.text.includes(piece)).toBe(false);
      expect(result.text).toContain(`note: "${HIDDEN}"`);
    }
  });
});
