/**
 * What Board provides to a chat's `&F12` (`conversation.reference-proof.task`, docs/reference-standard.md §6): the machine's
 * task ids, read once through `GET /v1/board/ids` and kept live, an address for each, and nothing for an id the machine does
 * not hold. Built as the shell builds a hook: over one client, on one daemon, against a scripted daemon that records reads.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, ReferenceProof } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import app from '../../../app/index.ts';
import { taskProof } from '../../../app/reference-proof-hooks.ts';
import { boardRuntimeOf } from '../../../app/views/runtime.ts';
import { PROJECT } from './board-support.ts';

const HOOK = 'conversation.reference-proof.task';
const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;

/** A daemon holding `ids`; every request is recorded, and `boardChanged` fires what the event feed would. */
const scripted = (ids: string[]) => {
  const sent: string[] = [];
  const listeners = new Set<(payload: unknown) => void>();
  const client = {
    call: async (route: string) => {
      sent.push(route);
      if (route === 'GET /v1/board/ids') return { ids };
      throw new Error(`no route ${route}`);
    },
    subscribe: (_event: unknown, listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as PluginClient;
  return {
    client,
    sent,
    boardChanged: (taskIds: string[]) => {
      for (const listener of [...listeners]) listener({ projectId: PROJECT, taskIds });
    },
  };
};

const proofOver = (client: PluginClient, daemon = 'daemon/laptop'): ReferenceProof => {
  const provide = hooks[HOOK];
  if (provide === undefined) throw new Error('Board provides no task proof');
  return provide({ client, daemon }) as ReferenceProof;
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

describe('conversation.reference-proof.task', () => {
  it('is a machine-wide proof with an address', () => {
    const { client } = scripted([]);
    const proof = proofOver(client);
    expect(proof.scope).toBe('machine');
    expect(typeof proof.href).toBe('function');
  });

  it('asks nothing until watched, then reads the id list once however many ask', async () => {
    const { client, sent } = scripted(['F12']);
    const proof = proofOver(client);
    expect(sent).toEqual([]);
    expect(proof.prove('F12', {})).toBeUndefined();
    const first = proof.watch({});
    const second = proof.watch({ ferret: 'f2' });
    await settle();
    expect(sent.filter(route => route === 'GET /v1/board/ids')).toHaveLength(1);
    first();
    second();
  });

  it('proves an id the machine holds, in any case, and says nothing of one it does not', async () => {
    const { client } = scripted(['F12', 'B7']);
    const proof = proofOver(client);
    proof.watch({});
    await settle();
    expect(proof.prove('F12', {})).toEqual({ key: 'F12', state: 'open' });
    expect(proof.prove('f12', {})).toEqual({ key: 'F12', state: 'open' });
    expect(proof.prove('F99', {})).toBeUndefined();
  });

  it('builds the address from the canonical id and this daemon only', async () => {
    const { client } = scripted(['F12']);
    const proof = proofOver(client, 'daemon/laptop');
    proof.watch({});
    await settle();
    expect(proof.href?.('F12', {})).toMatch(/^\/d\/[^/]*\/task\/F12$/u);
    expect(proof.href?.('not a task', {})).toBeUndefined();
  });

  it('opens a task beside the chat on screen, under its canonical id and on this machine; words that are no task ask for nothing', () => {
    const asked: unknown[] = [];
    const proof = (taken: boolean): ReferenceProof =>
      taskProof(boardRuntimeOf(scripted(['F12']).client), 'laptop', at => {
        asked.push(at);
        return taken;
      });
    expect(proof(true).here?.('f12', {}, null)).toBe(true);
    // No chat stands beside the words: the reader goes to the task's own address.
    expect(proof(false).here?.('F12', {}, null)).toBe(false);
    expect(asked).toEqual([
      { daemon: 'laptop', task: 'F12' },
      { daemon: 'laptop', task: 'F12' },
    ]);
    expect(proof(true).here?.('not a task', {}, null)).toBe(false);
    expect(asked).toHaveLength(2);
  });

  it('tells its listeners when the machine’s board moves, so a task made a moment ago links', async () => {
    const ids = ['F1'];
    const { client, boardChanged } = scripted(ids);
    const proof = proofOver(client);
    let told = 0;
    proof.subscribe(() => {
      told += 1;
    });
    proof.watch({});
    await settle();
    const before = told;
    boardChanged(['F2']);
    await settle();
    expect(told).toBeGreaterThan(before);
    expect(proof.prove('F2', {})?.state).toBe('open');
  });
});
