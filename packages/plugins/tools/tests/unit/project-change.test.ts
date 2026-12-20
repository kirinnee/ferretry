import { describe, expect, test } from 'bun:test';
import type { ToolsChange } from '../../daemon/lib/project-change.ts';
import { ID_A, ID_B, manifest, skill, world } from './support.ts';

const jq = manifest({ name: 'jq', secrets: [], setup: { kind: 'none' } });
const yq = manifest({ name: 'yq', secrets: [], setup: { kind: 'none' } });
const given = (pkg: typeof jq) => ({ manifest: pkg, skill: skill() });

async function withJq() {
  const w = world();
  await w.service.add({ project: 'ferretry', as: 'main', package: given(jq) });
  return w;
}

describe('one change at a time per project', () => {
  test('a second change to a project waits for the first; another project does not', async () => {
    const w = await withJq();
    const order: string[] = [];
    const gate = Promise.withResolvers<void>();
    const first = w.service.change('ferretry', async () => {
      await gate.promise;
      order.push('first');
    });
    const second = w.service.change(ID_A, async () => void order.push('second'));
    const removal = w.service.remove('jq', 'main').then(() => order.push('removal'));
    await w.service.change(ID_B, async () => void order.push('other project'));
    expect(order).toEqual(['other project']);
    gate.resolve();
    await Promise.all([first, second, removal]);
    expect(order).toEqual(['other project', 'first', 'second', 'removal']);
  });

  test('a change that threw blocks nothing, and its tx is dead once it ends', async () => {
    const w = await withJq();
    let kept: ToolsChange | undefined;
    await expect(
      w.service.change('ferretry', async tx => {
        kept = tx;
        throw new Error('half way');
      }),
    ).rejects.toThrow('half way');
    await expect((kept as ToolsChange).remove('jq', 'main')).rejects.toThrow('has ended');
    await w.service.remove('jq', 'main');
    expect(w.installs.files.size).toBe(0);
  });

  test('a removal or a choice that waited is read again: what is gone is said to be gone', async () => {
    const w = await withJq();
    await w.service.add({ project: 'ferretry', as: 'other', tool: 'jq' });
    const gate = Promise.withResolvers<void>();
    const holding = w.service.change('ferretry', async tx => {
      await gate.promise;
      await tx.remove('jq', 'other');
    });
    // Both are waited on from the start, so neither refusal is ever unheard.
    const gone = w.service.remove('jq', 'other').catch((error: unknown) => error);
    const chosen = w.service.use({ tool: 'jq', install: 'other' }).catch((error: unknown) => error);
    gate.resolve();
    await holding;
    expect(await gone).toMatchObject({ status: 404 });
    expect(await chosen).toMatchObject({ status: 404 });
  });
});

describe('an add whose secret names are exact', () => {
  const two = manifest({
    name: 'aws',
    secrets: [
      { name: 'AWS_PROFILE', describe: 'the profile', required: true },
      { name: 'AWS_REGION', describe: 'the region', required: false },
    ],
    setup: { kind: 'none' },
  });

  test('keeps only the names given, leaves an unnamed optional slot out, and refuses an unnamed required one', async () => {
    const w = world();
    await w.service.change('ferretry', async tx => {
      await expect(tx.add({ as: 'work', package: given(two), secrets: {} }, { exactSecrets: true })).rejects.toThrow(
        'needs a secret for AWS_PROFILE',
      );
      await tx.add({ as: 'work', package: given(two), secrets: { AWS_PROFILE: 'MINE' } }, { exactSecrets: true });
    });
    expect(w.installs.files.get(ID_A)?.tools['aws']?.installs['work']?.secrets).toEqual({
      AWS_PROFILE: '${secret:MINE}',
    });
  });
});

describe('putting a project back', () => {
  test('after adds and a removal, the file and the packages are exactly as they were', async () => {
    const w = await withJq();
    const file = structuredClone(w.installs.files.get(ID_A));
    await w.service.change('ferretry', async tx => {
      const before = await tx.snapshot(['jq', 'yq']);
      expect(before.packages['yq']).toBeNull();
      await tx.add({ as: 'main', package: given(yq) });
      await tx.remove('jq', 'main');
      expect(w.packages.stored.has('jq')).toBeFalse();
      await tx.restore(before);
    });
    expect(w.installs.files.get(ID_A)).toEqual(file as never);
    expect([...w.packages.stored.keys()]).toEqual(['jq']);
    expect(w.packages.stored.get('jq')?.skill).toEqual(skill());
  });

  test('a project that had nothing is left with nothing, and an unchanged one is not written', async () => {
    const w = world();
    await w.service.change('ferretry', async tx => {
      const before = await tx.snapshot(['jq']);
      expect(before).toEqual({ project: null, packages: { jq: null } });
      await tx.add({ as: 'main', package: given(jq) });
      await tx.restore(before);
      const writes = w.installs.writes;
      await tx.restore(before);
      expect(w.installs.writes).toBe(writes);
    });
    expect(w.installs.files.size).toBe(0);
    expect(w.packages.stored.size).toBe(0);
  });

  test('a package another project has since installed is not overwritten or taken away', async () => {
    const w = await withJq();
    await w.service.change('ferretry', async tx => {
      const before = await tx.snapshot(['jq']);
      await w.service.add({ project: 'liftoff-infra', as: 'main', tool: 'jq' });
      await tx.remove('jq', 'main');
      const theirs = { package: manifest({ name: 'jq', title: 'theirs' }), skill: skill() };
      w.packages.stored.set('jq', theirs);
      await tx.restore(before);
      expect(w.packages.stored.get('jq')).toBe(theirs);
    });
  });

  test('a restore the writer holds for the owner throws with its sentence, and the project stays unchangeable', async () => {
    const w = await withJq();
    await w.service.change('ferretry', async tx => {
      const before = await tx.snapshot(['jq']);
      await tx.remove('jq', 'main');
      w.installs.holdNext.add(ID_A);
      await expect(tx.restore(before)).rejects.toThrow('waits for the owner');
    });
    await expect(w.service.add({ project: 'ferretry', as: 'again', tool: 'jq' })).rejects.toMatchObject({
      status: 409,
    });
  });
});
