/**
 * What Skills provides to a chat's `/summary` and `$summary` (`conversation.reference-proof.skill`,
 * docs/reference-standard.md §6): the proof that a name is in THIS ferret's own catalog, read only while a text holding a skill
 * token is on screen, and a click that asks the machine again before it opens the Skills tab.
 */
import { describe, expect, it } from 'bun:test';
import type { AppHookProviders, ReferenceProof } from '@ferretry/app';
import { refusal, scripted } from './skills-support.ts';
import app from '../../../app/index.ts';
import { skillProof } from '../../../app/reference-proof-hooks.ts';

const HOOK = 'conversation.reference-proof.skill';
const hooks = (app as unknown as { readonly shell: { readonly hooks: AppHookProviders } }).shell.hooks;

const catalog = (...names: string[]) => ({
  harness: 'claude-code',
  skills: names.map(name => ({ name, description: `${name} does one thing`, scope: 'global', origin: 'claude-code' })),
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const proofOver = (answer: () => unknown) => {
  const world = scripted({ 'GET /v1/ferrets/:ferretId/skills': answer });
  const provide = hooks[HOOK];
  if (provide === undefined) throw new Error('Skills provides no skill proof');
  return { ...world, proof: provide({ client: world.client, daemon: 'studio' }) as ReferenceProof };
};

describe('conversation.reference-proof.skill', () => {
  it('is a per-ferret proof that opens a tab and has no address', () => {
    const { proof } = proofOver(() => catalog());
    expect(proof.scope).toBe('ferret');
    expect(proof.href).toBeUndefined();
    expect(typeof proof.open).toBe('function');
  });

  it('reads nothing until watched, then one catalog per ferret however many watch', async () => {
    const { proof, calls } = proofOver(() => catalog('summary'));
    expect(calls).toEqual([]);
    const a = proof.watch({ ferret: 'f1' });
    const b = proof.watch({ ferret: 'f1' });
    const c = proof.watch({ ferret: 'f2' });
    await settle();
    expect(calls.map(call => (call.init as { params: { ferretId: string } }).params.ferretId).sort()).toEqual([
      'f1',
      'f2',
    ]);
    a();
    b();
    c();
  });

  it('proves a name in this ferret’s catalog and says nothing for another ferret’s, or for a name not in it', async () => {
    const { proof } = proofOver(() => catalog('summary', 'review'));
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(proof.prove('summary', { ferret: 'f1' })).toEqual({ key: 'summary', state: 'open' });
    expect(proof.prove('nothing', { ferret: 'f1' })).toBeUndefined();
    // f2 was never read: the catalog of f1 is no evidence about it
    expect(proof.prove('summary', { ferret: 'f2' })).toBeUndefined();
    expect(proof.prove('summary', {})).toBeUndefined();
  });

  it('a refused read proves nothing', async () => {
    const world = scripted({
      'GET /v1/ferrets/:ferretId/skills': () => {
        throw refusal(403, 'forbidden', 'no');
      },
    });
    const provide = hooks[HOOK];
    const proof = provide?.({ client: world.client, daemon: 'studio' }) as ReferenceProof;
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(proof.prove('summary', { ferret: 'f1' })).toBeUndefined();
  });

  it('gives the catalog back with the last watch, so a later text reads it again', async () => {
    const { proof, calls } = proofOver(() => catalog('summary'));
    const release = proof.watch({ ferret: 'f1' });
    await settle();
    release();
    expect(proof.prove('summary', { ferret: 'f1' })).toBeUndefined();
    proof.watch({ ferret: 'f1' });
    await settle();
    expect(calls).toHaveLength(2);
  });

  it('a click asks the machine again and opens nothing for a skill that is gone', async () => {
    let names = ['summary'];
    const world = scripted({ 'GET /v1/ferrets/:ferretId/skills': () => catalog(...names) });
    const shown: unknown[] = [];
    const proof = skillProof(world.client, 'studio', request => shown.push(request));
    proof.watch({ ferret: 'f1' });
    await settle();
    proof.open?.('summary', { ferret: 'f1' });
    await settle();
    expect(shown).toEqual([{ daemon: 'studio', ferret: 'f1', panelId: 'skills' }]);
    names = [];
    proof.open?.('summary', { ferret: 'f1' });
    await settle();
    expect(shown).toHaveLength(1);
    expect(world.calls).toHaveLength(3);
  });
});

/* ───────── a skill installed after the catalog was read (B1): the want reads once, text until it is back, never "closed" ───────── */

describe('a skill a text names that is not in the held catalog', () => {
  it('is text, then a link once the one read that asks finds it; many texts share that read', async () => {
    let names: string[] = ['summary'];
    const { proof, calls } = proofOver(() => catalog(...names));
    const release = proof.watch({ ferret: 'f1' });
    await settle();
    expect(calls.length).toBe(1);
    names = ['summary', 'deploy'];
    for (let each = 0; each < 200; each += 1) proof.want?.(['deploy', `nope-${each % 5}`], { ferret: 'f1' });
    expect(proof.prove('deploy', { ferret: 'f1' })).toBeUndefined();
    await settle();
    expect(calls.length).toBe(2);
    expect(proof.prove('deploy', { ferret: 'f1' })).toEqual({ key: 'deploy', state: 'open' });
    expect(proof.prove('nope-1', { ferret: 'f1' })).toBeUndefined();
    for (let each = 0; each < 200; each += 1) proof.want?.(['deploy', `nope-${each % 5}`], { ferret: 'f1' });
    await settle();
    expect(calls.length).toBe(2);
    release();
  });

  it('keeps a failed read as text and reads quietly while a text only shows it', async () => {
    let fail = false;
    const { proof, calls } = proofOver(() => {
      if (fail) throw Object.assign(new Error('offline'), { status: 503 });
      return catalog('summary');
    });
    proof.watch({ ferret: 'f1' });
    await settle();
    expect((calls[0]?.init as { quiet?: boolean } | undefined)?.quiet).toBe(true);
    fail = true;
    proof.want?.(['deploy'], { ferret: 'f1' });
    await settle();
    expect(proof.prove('deploy', { ferret: 'f1' })).toBeUndefined();
    expect(proof.prove('summary', { ferret: 'f1' })?.state).toBe('open');
  });
});
