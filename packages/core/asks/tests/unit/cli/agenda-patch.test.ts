import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type AskDocument,
  MACHINE_AGENDA_ID,
  MAX_DOCUMENT_FILE_BYTES,
  MAX_DOCUMENT_TAB_BYTES,
} from '../../../contract/index.ts';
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
  urgency: 1,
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
    expect(text).toContain('fy agenda patch A3 --file');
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

describe('fy agenda patch', () => {
  test('what show --yaml printed, read back with no edits, is sent as the same document: "no change"', async () => {
    const shown = rig({});
    await shown.verb('agenda show <id>', ['A3'], { yaml: true });
    const t = rig({ file: shown.out.join(''), put: () => ({ etag: 'A3.v2', changed: false }) });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f.yaml' })).toBe(0);
    expect(t.calls[0]?.route).toBe(PUT_ROUTE);
    expect(t.calls[0]?.init?.body).toEqual(DOCUMENT);
    expect(t.out.join('')).toContain('no change');
  });

  test('an edited file is sent whole and reported with the new etag; writing advice goes to stderr', async () => {
    const edited = `etag: A3.v2\nkind: choice\ntitle: Relay region\nwhy: new\noptions:\n  - label: East\n  - label: West\nurgency: 1\ntabs: []\n`;
    const t = rig({ file: edited, put: () => ({ etag: 'A3.v3', changed: true, warnings: ['say it shorter'] }) });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: '-' })).toBe(0);
    expect(t.calls[0]?.init?.body).toMatchObject({ title: 'Relay region', tabs: [], etag: 'A3.v2' });
    expect(t.out.join('')).toContain('patched (A3.v3)');
    expect(t.err.join('')).toContain('say it shorter');
    const json = rig({ file: edited });
    expect(await json.verb('agenda patch <id>', ['A3'], { file: '-', json: true })).toBe(0);
    expect(JSON.parse(json.out.join(''))).toEqual({ etag: 'A3.v3', changed: true });
  });

  test('a file that does not parse, is not an item, or is not named is refused and nothing is sent', async () => {
    const broken = rig({ file: 'title: [unclosed' });
    expect(await broken.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(broken.err.join('')).toContain('does not parse');
    const typo = rig({ file: 'etag: A3.v2\nkind: choice\ntitel: x\n' });
    expect(await typo.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(typo.err.join('')).toContain('is not an item document');
    const unnamed = rig({});
    expect(await unnamed.verb('agenda patch <id>', ['A3'])).toBe(1);
    expect(unnamed.err.join('')).toContain('say which file');
    const machine = rig({ file: 'x: 1' });
    expect(await machine.verb('agenda patch <id>', ['A3'], { file: 'f', session: MACHINE_AGENDA_ID })).toBe(1);
    expect([broken, typo, unnamed, machine].flatMap(each => each.calls)).toEqual([]);
  });

  test('a refusal from the daemon (stale etag) is its sentence with exit 1', async () => {
    const t = rig({
      file: `etag: A3.v1\nkind: choice\ntitle: x\nwhy: y\noptions:\n  - label: a\n  - label: b\nurgency: 1\ntabs: []\n`,
      put: () => {
        throw new Error('the item changed since you read it: show it again, then patch');
      },
    });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(t.err.join('')).toContain('changed since you read it');
  });

  test('when the daemon cannot say whether it applied, the item is read again and the answer says so', async () => {
    const t = rig({
      file: `etag: A3.v1\nkind: choice\ntitle: x\nwhy: y\noptions:\n  - label: a\n  - label: b\nurgency: 1\ntabs: []\n`,
      put: () => {
        throw Object.assign(new Error('unknown'), { status: 409, code: 'outcome_unknown' });
      },
    });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(0);
    expect(t.err.join('')).toContain('cannot say whether that went through');
    expect(t.calls.map(call => call.route)).toEqual([PUT_ROUTE, DOC_ROUTE]);
    expect(t.out.join('')).toContain('patched (A3.v2)');
  });

  test('the verb takes one id and only --file', async () => {
    const t = rig({});
    expect(await t.verb('agenda patch <id>', [], { file: 'f' })).toBe(1);
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f', nonsense: true })).toBe(1);
    expect(t.err.join('')).toContain('usage: fy agenda patch <id> --file');
  });
});

describe('how big a patch file may be', () => {
  const head = 'etag: A3.v2\nkind: reply\ntitle: Big\nwhy: y\nurgency: 1\ntabs:\n';
  const tab = (name: string) =>
    `  - name: ${name}\n    body: |-\n${'      x\n'.repeat(1)}      ${'y'.repeat(MAX_DOCUMENT_TAB_BYTES - 10)}\n`;

  test('an item at the store’s own maximum (six full tabs, over 256 KiB) is accepted', async () => {
    const file = head + ['A', 'B', 'C', 'D', 'E', 'F'].map(tab).join('');
    expect(Buffer.byteLength(file)).toBeGreaterThan(256 * 1_024);
    const t = rig({ file });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(0);
    expect((t.calls[0]?.init?.body as AskDocument | undefined)?.tabs).toHaveLength(6);
  });

  test('a file above the most an item can hold is refused by size, before anything is parsed or sent', async () => {
    const t = rig({ file: 'x'.repeat(MAX_DOCUMENT_FILE_BYTES + 1) });
    expect(await t.verb('agenda patch <id>', ['A3'], { file: 'f' })).toBe(1);
    expect(t.err.join('')).toContain('KiB an item document may be');
    expect(t.calls).toEqual([]);
  });
});
