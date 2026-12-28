import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { documentYaml } from '@ferretry/std/yaml';
import {
  type AskDocument,
  MACHINE_AGENDA_ID,
  AskDocumentSchema,
  MAX_AGENDA_TABS_LENGTH,
  MAX_DOCUMENT_FILE_BYTES,
} from '../../../contract/index.ts';
import { MAX_CONTEXT, MAX_TITLE, MAX_WHY } from '../../../contract/v2/index.ts';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

const DOC_ROUTE = 'GET /v1/ferrets/:ferretId/agenda/:id/document';
const PUT_ROUTE = 'PUT /v1/ferrets/:ferretId/agenda/:id';

const DOCUMENT: AskDocument = {
  etag: 'A3.v2',
  kind: 'choice',
  title: 'Relay',
  why: 'Pick the region.\nTwo are near.',
  options: [{ label: 'East' }, { label: 'West', description: 'closer to users' }],
  tabs: [{ name: 'Plan', body: 'one\n\ntwo' }],
};

interface Rig {
  readonly calls: { route: string; init?: { params?: Record<string, string>; body?: unknown } }[];
  readonly out: string[];
  readonly err: string[];
  verb(name: string, args?: string[], flags?: VerbInvocation['options']): Promise<number | undefined>;
}

function rig(options: {
  readonly file?: string;
  readonly put?: (body: unknown) => unknown;
  readonly env?: Record<string, string>;
}): Rig {
  const calls: Rig['calls'] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      calls.push({ route, ...(init === undefined ? {} : { init: init as never }) });
      if (route === DOC_ROUTE) return { document: DOCUMENT, etag: DOCUMENT.etag } as never;
      if (route === PUT_ROUTE)
        return (options.put ?? (() => ({ etag: 'A3.v3', changed: true })))(
          (init as never as { body: unknown }).body,
        ) as never;
      throw new Error(`unexpected ${route}`);
    },
    subscribe: () => () => {},
  };
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const half = cli.build?.({
    manifest,
    client,
    io,
    env: options.env ?? { FY_SESSION_ID: 'f1' },
    readText: async () => options.file ?? '',
    clock: { now: () => ({}) as never, nowMs: () => Date.parse('2026-12-11T09:00:00.000Z') },
  });
  if (half === undefined) throw new Error('missing CLI half');
  const verb: Rig['verb'] = async (name, args = [], flags = {}) =>
    await (half.verbs as unknown as Record<string, (invocation: VerbInvocation) => Promise<number>>)[name]?.({
      args,
      options: flags,
    });
  return { calls, out, err, verb };
}

describe('fy agenda show --yaml', () => {
  test('prints the item as one YAML file with its etag, Markdown as literal blocks', async () => {
    const t = rig({});
    expect(await t.verb('agenda show <id>', ['A3'], { yaml: true })).toBe(0);
    const text = t.out.join('');
    expect(text).toContain('etag: A3.v2');
    expect(text).toContain('why: |-');
    expect(text).toContain('fy agenda put A3 --file');
    expect(t.calls.map(call => call.route)).toEqual([DOC_ROUTE]);
    expect(t.calls[0]?.init?.params).toEqual({ ferretId: 'f1', id: 'A3' });
  });

  test('is refused with --json or --tab, which print other things, and for the machine agenda', async () => {
    const t = rig({});
    expect(await t.verb('agenda show <id>', ['A3'], { yaml: true, json: true })).toBe(1);
    expect(await t.verb('agenda show <id>', ['A3'], { yaml: true, tab: 'Plan' })).toBe(1);
    expect(await t.verb('agenda show <id>', ['A3'], { yaml: true, session: MACHINE_AGENDA_ID })).toBe(1);
    expect(t.err.join('')).toContain('cannot go with --json or --tab');
    expect(t.err.join('')).toContain('machine agenda has no document');
    expect(t.calls).toEqual([]);
  });
});

describe('fy agenda put', () => {
  test('what show --yaml printed, read back with no edits, is sent as the same document: "no change"', async () => {
    const shown = rig({});
    await shown.verb('agenda show <id>', ['A3'], { yaml: true });
    const t = rig({ file: shown.out.join(''), put: () => ({ etag: 'A3.v2', changed: false }) });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f.yaml' })).toBe(0);
    expect(t.calls[0]?.route).toBe(PUT_ROUTE);
    expect(t.calls[0]?.init?.body).toEqual(DOCUMENT);
    expect(t.out.join('')).toContain('no change');
  });

  test('an edited file is sent whole and reported with the new etag; writing advice goes to stderr', async () => {
    const edited = `etag: A3.v2\nkind: choice\ntitle: Relay region\nwhy: new\noptions:\n  - label: East\n  - label: West\ntabs: []\n`;
    const t = rig({ file: edited, put: () => ({ etag: 'A3.v3', changed: true, warnings: ['say it shorter'] }) });
    expect(await t.verb('agenda put <id>', ['A3'], { file: '-' })).toBe(0);
    expect(t.calls[0]?.init?.body).toMatchObject({ title: 'Relay region', tabs: [], etag: 'A3.v2' });
    expect(t.out.join('')).toContain('written (A3.v3)');
    expect(t.err.join('')).toContain('say it shorter');
    const json = rig({ file: edited });
    expect(await json.verb('agenda put <id>', ['A3'], { file: '-', json: true })).toBe(0);
    expect(JSON.parse(json.out.join(''))).toEqual({ etag: 'A3.v3', changed: true });
  });

  test('a file that does not parse, is not an item, or is not named is refused and nothing is sent', async () => {
    const broken = rig({ file: 'title: [unclosed' });
    expect(await broken.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(broken.err.join('')).toContain('does not parse');
    const typo = rig({ file: 'etag: A3.v2\nkind: choice\ntitel: x\n' });
    expect(await typo.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(typo.err.join('')).toContain('is not an item document');
    const unnamed = rig({});
    expect(await unnamed.verb('agenda put <id>', ['A3'])).toBe(1);
    expect(unnamed.err.join('')).toContain('say which file');
    const machine = rig({ file: 'x: 1' });
    expect(await machine.verb('agenda put <id>', ['A3'], { file: 'f', session: MACHINE_AGENDA_ID })).toBe(1);
    expect([broken, typo, unnamed, machine].flatMap(each => each.calls)).toEqual([]);
  });

  test('a refusal from the daemon (stale etag) is its sentence with exit 1', async () => {
    const t = rig({
      file: `etag: A3.v1\nkind: choice\ntitle: x\nwhy: y\noptions:\n  - label: a\n  - label: b\ntabs: []\n`,
      put: () => {
        throw new Error('the item changed since you read it: show it again, then put');
      },
    });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(t.err.join('')).toContain('changed since you read it');
  });

  test('when the daemon cannot say whether it applied, the item is read again and the answer says so', async () => {
    const t = rig({
      file: `etag: A3.v1\nkind: choice\ntitle: x\nwhy: y\noptions:\n  - label: a\n  - label: b\ntabs: []\n`,
      put: () => {
        throw Object.assign(new Error('unknown'), { status: 409, code: 'outcome_unknown' });
      },
    });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(0);
    expect(t.err.join('')).toContain('cannot say whether that went through');
    expect(t.calls.map(call => call.route)).toEqual([PUT_ROUTE, DOC_ROUTE]);
    expect(t.out.join('')).toContain('written (A3.v2)');
  });

  test('the verb takes one id and only --file', async () => {
    const t = rig({});
    expect(await t.verb('agenda put <id>', [], { file: 'f' })).toBe(1);
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f', nonsense: true })).toBe(1);
    expect(t.err.join('')).toContain('usage: fy agenda put <id> --file');
  });
});

describe('how big a patch file may be', () => {
  /** The fullest item a raise allows: every word at its limit and the tabs at their total, six of them. */
  const fullest = (character: string): AskDocument => {
    const words = (length: number) => character.repeat(Math.floor(length / character.length));
    return {
      etag: 'A3.v2',
      kind: 'reply',
      title: words(MAX_TITLE),
      why: words(MAX_WHY),
      recommendation: words(MAX_WHY),
      howToResolve: words(MAX_WHY),
      context: words(MAX_CONTEXT),
      tabs: ['A', 'B', 'C', 'D', 'E', 'F'].map((name, index) => ({
        name,
        body: words(Math.floor(MAX_AGENDA_TABS_LENGTH / 6) + (index === 0 ? MAX_AGENDA_TABS_LENGTH % 6 : 0)),
      })),
    };
  };

  test('the fullest item a raise allows (over 256 KiB) is a legal document and passes the file cap', async () => {
    const document = fullest('y');
    expect(AskDocumentSchema.safeParse(document).success).toBe(true);
    const file = documentYaml({ ...document }, []);
    expect(Buffer.byteLength(file)).toBeGreaterThan(256 * 1_024);
    expect(Buffer.byteLength(file)).toBeLessThan(MAX_DOCUMENT_FILE_BYTES);
    const t = rig({ file });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(0);
    expect((t.calls[0]?.init?.body as AskDocument | undefined)?.tabs).toHaveLength(6);
  });

  test('the same item in four-byte characters still fits the cap', async () => {
    const document = fullest('😀');
    expect(AskDocumentSchema.safeParse(document).success).toBe(true);
    expect(Buffer.byteLength(documentYaml({ ...document }, []))).toBeLessThan(MAX_DOCUMENT_FILE_BYTES);
  });

  test('a file above the most an item can hold is refused by size, before anything is parsed or sent', async () => {
    const t = rig({ file: 'x'.repeat(MAX_DOCUMENT_FILE_BYTES + 1) });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(t.err.join('')).toContain('KiB an item document may be');
    expect(t.calls).toEqual([]);
  });

  test('urgency is not a key of a document', async () => {
    const t = rig({ file: 'etag: A3.v1\nkind: reply\ntitle: x\nwhy: y\nurgency: 2\ntabs: []\n' });
    expect(await t.verb('agenda put <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(t.calls).toEqual([]);
  });
});

test('an older item’s file whose words YAML would drop is refused with its line, and nothing is written', async () => {
  const t = rig({ file: 'etag: x\nkind: choice\ntitle: Pick #T3 first\n' });
  expect(await t.verb('agenda put <id>', ['A3'], { file: 'f.yaml' })).toBe(1);
  expect(t.err.join('')).toContain('f.yaml, line 3: YAML reads #T3 as a comment');
  expect(t.calls.filter(call => !call.route.startsWith('GET '))).toEqual([]);
});
