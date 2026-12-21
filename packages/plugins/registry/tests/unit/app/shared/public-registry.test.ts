import { beforeAll, describe, expect, it } from 'bun:test';
import type { z } from 'zod';
import {
  PublicRegistryController,
  parsePublicFragment,
  PUBLIC_UNAVAILABLE,
} from '../../../../app/features/public/public-registry.ts';
import type { GuestSubscription } from '../../../../app/lib/member-keys.ts';
import { crypto, newIdentity, signedFile, skillItem, signedVersionsOf } from '../support/registry-files.ts';
import { signRegistryManifest } from '../../../support/registry-crypto.ts';

let fixture: Awaited<ReturnType<typeof setup>>;
async function setup() {
  const identity = await newIdentity();
  const item = skillItem(identity.daemonId);
  const file = await signedFile(identity, [item]);
  const signed = await signRegistryManifest(crypto, identity, {
    ...file.signedManifest.manifest,
    visibility: 'public',
  });
  if (!signed.ok) throw new Error(signed.reason);
  const seed = {
    daemonId: identity.daemonId,
    daemonUrl: 'https://publisher.example.test',
    registryId: item.registryId,
  };
  const guests = new Map<string, GuestSubscription>();
  const seen: string[] = [];
  const answers = new Map<string, unknown>([
    [`/v1/shared/public/${item.registryId}/manifest`, signed.value],
    [`/v1/shared/public/${item.registryId}/items/${item.itemId}/1`, item],
    [
      `/v1/shared/public/${item.registryId}/items/${item.itemId}/versions`,
      await signedVersionsOf(identity, signed.value.manifest, [item], 1),
    ],
  ]);
  let closed = 0;
  const controller = new PublicRegistryController({
    crypto,
    now: () => new Date('2026-12-21T16:00:00Z'),
    store: {
      listGuests: async () => [...guests.values()],
      saveGuest: async sub => {
        guests.set(sub.registryId, sub);
      },
      forgetGuest: async (_daemon, registry) => {
        guests.delete(registry);
      },
    },
    openClient: async () => ({
      request: async <T>(path: string, schema: z.ZodType<T>) => {
        seen.push(path);
        const answer = answers.get(path);
        if (answer instanceof Error) throw answer;
        return schema.parse(answer);
      },
      close: () => {
        closed += 1;
      },
    }),
  });
  return { identity, item, seed, controller, guests, seen, answers, signed: signed.value, closed: () => closed };
}
beforeAll(async () => {
  fixture = await setup();
});

describe('public registry browser model', () => {
  it('reads only a code-free registry link and refuses mixed, duplicate and unknown fields', () => {
    const { seed } = fixture;
    const fragment = `#v1;url=${encodeURIComponent(seed.daemonUrl)};fp=${seed.daemonId};registry=${seed.registryId}`;
    expect(parsePublicFragment(fragment)).toEqual(seed);
    for (const tail of [';registry=other', ';unknown=value', ';code=', ';share='])
      expect(() => parsePublicFragment(fragment + tail)).toThrow();
    expect(() => parsePublicFragment(fragment.replace('https%3A', 'file%3A'))).toThrow();
  });
  it('browses without saving or minting keys, and follows only its verified registry', async () => {
    const { controller, seed, guests, seen } = await setup();
    const view = await controller.browse(seed);
    expect(view.kind).toBe('ok');
    expect(guests.size).toBe(0);
    if (view.kind !== 'ok') throw new Error('no view');
    await controller.follow(seed, view.value);
    const [stored] = await controller.list();
    expect(stored).toMatchObject({ ...seed, kind: 'guest' });
    expect(Object.keys(stored!)).not.toContain('signingKey');
    expect(Object.keys(stored!)).not.toContain('keyId');
    expect(seen).toEqual([`/v1/shared/public/${seed.registryId}/manifest`]);
    await controller.forget(seed);
    expect(await controller.list()).toEqual([]);
    expect(() => controller.follow({ ...seed, registryId: 'other' }, view.value)).toThrow();
  });
  it('opens the signed item through the existing file review and reads signed versions', async () => {
    const { controller, seed, item, signed } = await setup();
    const view = await controller.browse(seed);
    if (view.kind !== 'ok') throw new Error('no view');
    const opened = await controller.openItem(seed, view.value, signed.manifest.items[0]!);
    expect(opened.kind).toBe('ok');
    if (opened.kind === 'ok') {
      expect(opened.value.opened.manifest.visibility).toBe('public');
      expect(opened.value.item).toEqual(item);
    }
    expect((await controller.versions(seed, view.value, item.itemId)).kind).toBe('ok');
  });
  it('never opens a changed item or believes a manifest with the wrong publisher or registry', async () => {
    const { controller, seed, item, answers, signed } = await setup();
    const view = await controller.browse(seed);
    if (view.kind !== 'ok') throw new Error('no view');
    answers.set(`/v1/shared/public/${seed.registryId}/items/${item.itemId}/1`, { ...item, summary: 'changed' });
    expect((await controller.openItem(seed, view.value, signed.manifest.items[0]!)).kind).toBe('failed');
    expect((await controller.browse({ ...seed, daemonId: `fy_daemon_${'a'.repeat(43)}` })).kind).toBe('failed');
    expect((await controller.browse({ ...seed, registryId: 'other' })).kind).toBe('failed');
  });
  it('uses the same sentence for refused, missing and offline registries; never falls back to saved items', async () => {
    const { controller, seed, answers } = await setup();
    for (const reason of [new Error('private'), new Error('unknown'), new Error('offline')]) {
      answers.set(`/v1/shared/public/${seed.registryId}/manifest`, reason);
      expect(await controller.browse(seed)).toEqual({
        kind: 'failed',
        problem: { kind: 'gone', sentence: PUBLIC_UNAVAILABLE },
      });
    }
  });
  it('closes each guest client when a read finishes', async () => {
    const rig = await setup();
    await rig.controller.browse(rig.seed);
    expect(rig.closed()).toBe(1);
  });
});
