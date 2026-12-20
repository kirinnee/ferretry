import { describe, expect, test } from 'bun:test';
import type { PluginClient, VerbInvocation } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import { fakeWritingDocument } from '../../contract/testing/index.ts';
import manifest from '../../manifest.ts';

function harness(
  options: {
    read?: (path: string) => Promise<string>;
    noReader?: true;
    fail?: string;
    held?: string;
    /** Another save landed after this one's commit: the reply reads THEIR words, and this save was still in effect. */
    superseded?: true;
  } = {},
) {
  const sent: { route: string; body?: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client: PluginClient = {
    call: async (route, init) => {
      sent.push({ route, ...(init?.body === undefined ? {} : { body: init.body }) });
      if (options.fail !== undefined) throw new Error(options.fail);
      const body = init?.body as { text?: string } | undefined;
      if (route === 'PUT /v1/writing' && options.held !== undefined)
        return {
          ...fakeWritingDocument({ text: 'Old words.', isDefault: false, held: [options.held] }),
          inEffect: false,
        } as never;
      if (route === 'PUT /v1/writing' && options.superseded !== undefined)
        return { ...fakeWritingDocument({ text: 'Newer words.', isDefault: false }), inEffect: true } as never;
      if (route === 'PUT /v1/writing')
        return {
          ...fakeWritingDocument({ text: body?.text ?? '', isDefault: body?.text === '' }),
          inEffect: true,
        } as never;
      return fakeWritingDocument({ problems: [] }) as never;
    },
    subscribe: () => () => {},
  };
  const build = cli.build;
  if (build === undefined) throw new Error('the writing cli half has no build');
  const verbs = build({
    manifest,
    client,
    io: { out: t => out.push(t), err: t => err.push(t), isTty: false },
    ...(options.noReader === true ? {} : { readText: options.read ?? (async () => 'from file') }),
  }).verbs as Record<string, (i: VerbInvocation) => Promise<number>>;
  const run = (verb: string, args: string[] = [], opts: VerbInvocation['options'] = {}) =>
    (verbs[verb] as (i: VerbInvocation) => Promise<number>)({ args, options: opts });
  return { sent, out, err, run, verbs };
}

describe('fy writing', () => {
  test('every verb the manifest declares has a handler', () => {
    const { verbs } = harness();
    expect(Object.keys(verbs).toSorted()).toEqual(manifest.actions.cli.map(verb => verb.verb).toSorted());
  });

  test('prints the prompt, or the document as JSON', async () => {
    const { run, out } = harness();
    expect(await run('writing')).toBe(0);
    expect(out.join('')).toContain('Durian Markdown');
    out.length = 0;
    await run('writing', [], { json: true });
    expect(JSON.parse(out[0] as string)).toMatchObject({ isDefault: true, etag: 'e1' });
  });

  test('a broken file says so on stderr and still prints the prompt in effect', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const client = {
      call: async () => fakeWritingDocument({ problems: ['line 2: bad'] }),
      subscribe: () => () => {},
    } as unknown as PluginClient;
    const verbs = cli.build?.({ manifest, client, io: { out: t => out.push(t), err: t => err.push(t), isTty: false } })
      .verbs as Record<string, (i: VerbInvocation) => Promise<number>>;
    expect(await verbs.writing?.({ args: [], options: {} })).toBe(0);
    expect(err.join('')).toContain('Problem: line 2: bad');
    expect(err.join('')).toContain('last good version');
    expect(out.join('')).toContain('Durian Markdown');
  });

  test('set reads the file, sends it with the etag just read, and says it is saved', async () => {
    const { run, sent, out } = harness();
    expect(await run('writing set', ['p.md'])).toBe(0);
    expect(sent.map(entry => entry.route)).toEqual(['GET /v1/writing', 'PUT /v1/writing']);
    expect(sent[1]?.body).toEqual({ text: 'from file', etag: 'e1' });
    expect(out.join('')).toContain('saved');
    expect(out.join('')).toContain('Running ferrets were told');
  });

  test('a HELD set says it is held, names what waits, keeps the old prompt in effect and is not reported saved', async () => {
    const held = harness({ held: 'adds a secret reference' });
    expect(await held.run('writing set', ['p.md'])).toBe(0);
    expect(held.out.join('')).toContain('HELD');
    expect(held.out.join('')).toContain('old prompt is still in effect');
    expect(held.out.join('')).not.toContain('saved');
    expect(held.err.join('')).toContain('adds a secret reference');
    // JSON mode still says it on stderr.
    const json = harness({ held: 'adds a secret reference' });
    await json.run('writing set', ['p.md'], { json: true });
    expect(JSON.parse(json.out[0] as string).held).toEqual(['adds a secret reference']);
    expect(json.err.join('')).toContain('HELD');
    // A held edit of someone else's beside a save that took effect is named, and the save is still reported saved.
    const beside = harness({ held: 'x' });
    await beside.run('writing reset');
    expect(beside.out.join('')).toContain('built-in');
    expect(beside.err.join('')).toContain('HELD');
  });

  test('a save that took effect is said saved even when a newer save has since changed the words the reply reads', async () => {
    const superseded = harness({ superseded: true });
    expect(await superseded.run('writing set', ['p.md'])).toBe(0);
    expect(superseded.out.join('')).toContain('saved');
    expect(superseded.out.join('')).not.toContain('HELD');
  });

  test('set with an empty file, and reset, restore the built-in prompt', async () => {
    const empty = harness({ read: async () => '' });
    await empty.run('writing set', ['-']);
    expect(empty.out.join('')).toContain('built-in');
    const reset = harness();
    expect(await reset.run('writing reset', [], { json: true })).toBe(0);
    expect(reset.sent[1]?.body).toEqual({ text: '', etag: 'e1' });
    expect(JSON.parse(reset.out[0] as string).isDefault).toBe(true);
    const plain = harness();
    await plain.run('writing reset');
    expect(plain.out.join('')).toContain('built-in');
  });

  test('set needs a file and a shell that can read one; a refusal prints its sentence and exits 1', async () => {
    const none = harness();
    expect(await none.run('writing set')).toBe(1);
    expect(none.err.join('')).toContain('name a file');
    expect(await harness().run('writing set', [''])).toBe(1);
    const blind = harness({ noReader: true });
    expect(await blind.run('writing set', ['p.md'])).toBe(1);
    expect(blind.err.join('')).toContain('cannot read a file');
    const refused = harness({ fail: 'writing.yaml changed while you were editing it' });
    expect(await refused.run('writing')).toBe(1);
    expect(refused.err.join('')).toContain('changed while you were editing');
    const odd = harness();
    odd.verbs; // a thrown non-Error is said as text
    expect(
      await cli
        .build?.({
          manifest,
          client: {
            call: async () => Promise.reject('plain text'),
            subscribe: () => () => {},
          } as unknown as PluginClient,
          io: { out() {}, err: t => odd.err.push(t), isTty: false },
        })
        .verbs.writing?.({ args: [], options: {} }),
    ).toBe(1);
    expect(odd.err.join('')).toContain('plain text');
  });
});
