/**
 * What Pulls provides to a text's `%pull:octo/demo#7` (`conversation.reference-proof.pull`): proved by the repositories of the ferret's
 * project and nothing else, opened as a tab beside the chat at its file and lines, or as its whole page.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders } from '@ferretry/app';
import app from '../../../app/index.ts';
import type { PullsClient } from '../../../app/lib/client.ts';
import type { Thing } from '../../../app/lib/thing.ts';
import { wordsPressed } from '../../../app/lib/quoted-words.ts';
import { pullProof } from '../../../app/reference-proof-hooks.ts';

const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;
const PROJECT = '11111111-1111-4111-8111-111111111111';
const row = (owner: string, name: string, over: Record<string, unknown> = {}) => ({
  repo: { provider: 'github', owner, name },
  ci: 'not-read',
  word: 'Not read yet',
  ...over,
});

const machine = () => {
  const calls: string[] = [];
  const client: PullsClient = {
    call: (async (route: string) => {
      calls.push(route);
      return {
        outcome: 'project',
        project: PROJECT,
        name: 'harbor',
        watch: true,
        repos: [row('Octo', 'demo'), row('octo', 'locked', { needsAccount: true })],
        elsewhere: [],
      };
    }) as PullsClient['call'],
  };
  return { client, calls };
};
const ZOE = { ferret: 'zoe' };
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
};

/** A proof whose read is back, and what it was asked to open. */
const read = async (beside = true) => {
  const { client, calls } = machine();
  const opened: Thing[] = [];
  const proof = pullProof(client, 'studio', (daemon, thing) => ({
    name: '',
    to: `/d/${daemon}/its-page`,
    here: () => {
      opened.push(thing);
      return beside;
    },
  }));
  const stop = proof.watch(ZOE);
  await settle();
  return { proof, calls, opened, stop };
};

describe('conversation.reference-proof.pull', () => {
  it('is given by the Pulls half itself, for a ferret', () => {
    const proof = hooks['conversation.reference-proof.pull']?.({ client: machine().client as never, daemon: 'studio' });
    expect(proof).toMatchObject({ scope: 'ferret' });
  });

  it('proves a repository of the ferret’s project that an account can read, by one read, and no other', async () => {
    const { proof, calls } = await read();
    for (const key of ['octo/demo#7', 'Octo/Demo#8', 'octo/demo#7:src/a.ts:10-12'])
      expect(proof.prove(key, ZOE)).toEqual({ key, state: 'open' });
    for (const key of ['someone/else#7', 'octo/locked#7', 'octo/demo', 'octo/demo#7:../a.ts'])
      expect(proof.prove(key, ZOE)).toBeUndefined();
    // Another ferret's project, or no ferret at all, is not this one's.
    expect(proof.prove('octo/demo#7', { ferret: 'kit' })).toBeUndefined();
    expect(proof.prove('octo/demo#7', {})).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it('tells its readers when the answer is there, and reads nothing for a text without a ferret', async () => {
    const { client, calls } = machine();
    const proof = pullProof(client, 'studio');
    let told = 0;
    const off = proof.subscribe(() => {
      told += 1;
    });
    proof.watch({})();
    await settle();
    expect(calls).toEqual([]);
    const stop = proof.watch(ZOE);
    await settle();
    expect(told).toBe(1);
    stop();
    off();
  });

  it('opens beside the chat at the file and lines, old side too, also from an item laid over the chat', async () => {
    const { proof, opened } = await read();
    const inChat = { closest: () => null } as unknown as HTMLElement;
    const inItem = { closest: () => ({}) } as unknown as HTMLElement;
    const pull = { kind: 'pull', project: PROJECT, owner: 'Octo', name: 'demo', number: 7 } as const;
    expect(proof.here?.('octo/demo#7', ZOE, inChat)).toBe(true);
    expect(proof.here?.('octo/demo#7:src/a.ts:10-12', ZOE, inChat)).toBe(true);
    expect(proof.here?.('octo/demo#7:src/a.ts:L4', ZOE, inChat)).toBe(true);
    expect(opened).toEqual([
      pull,
      { ...pull, tab: 'files', at: { path: 'src/a.ts', line: 10, endLine: 12 } },
      { ...pull, tab: 'files', at: { path: 'src/a.ts', line: 4, side: 'left' } },
    ]);
    expect(proof.here?.('octo/demo#7', ZOE, inItem)).toBe(true);
    expect(opened[3]).toEqual(pull);
    expect(proof.here?.('someone/else#7', ZOE, inChat)).toBe(false);
    expect(opened).toHaveLength(4);
  });

  it('takes the words quoted under it along, also where its whole page opens', async () => {
    const { proof } = await read(false);
    const quote = { nodeName: 'BLOCKQUOTE', childNodes: [{ nodeType: 3, textContent: 'return high tide;' }] };
    const pressed = { closest: () => null, nextElementSibling: quote } as unknown as HTMLElement;
    const at = { path: 'src/a.ts', line: 10, endLine: 12 };
    expect(proof.here?.('octo/demo#7:src/a.ts:10-12', ZOE, pressed)).toBe(false);
    expect(wordsPressed({ owner: 'octo', name: 'demo', number: 7, at })).toBe('return high tide;');
    proof.here?.('octo/demo#7:src/a.ts:10-12', ZOE);
    expect(wordsPressed({ owner: 'octo', name: 'demo', number: 7, at })).toBeUndefined();
  });

  it('has the address of its whole page, with its place', async () => {
    const { client } = machine();
    const proof = pullProof(client, 'studio');
    proof.watch(ZOE);
    await settle();
    const to = new URL(proof.href?.('octo/demo#7:src/a.ts:10-12', ZOE) ?? '', 'http://app.invalid');
    expect(to.pathname).toBe(`/d/studio/pulls/${PROJECT}/Octo~demo/7`);
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      tab: 'files',
      file: 'src/a.ts',
      line: '10',
      end: '12',
    });
    expect(proof.href?.('someone/else#7', ZOE)).toBeUndefined();
  });
});
