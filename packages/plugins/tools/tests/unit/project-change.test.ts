import { describe, expect, test } from 'bun:test';
import type { ToolsChange } from '../../daemon/lib/project-change.ts';
import { ID_A, ID_B, manifest, skill, world } from './support.ts';

const plain = (name: string, over: Partial<Parameters<typeof manifest>[0]> = {}) =>
  manifest({ name, secrets: [], setup: { kind: 'none' }, ...over });
const jq = plain('jq');
const yq = plain('yq');
const gh = plain('gh');
const given = (pkg: typeof jq) => ({ manifest: pkg, skill: skill() });
/** Lets everything that can run, run: a write that never answers stays unanswered. */
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

async function withJq() {
  const w = world();
  await w.service.add({ project: 'ferretry', as: 'main', package: given(jq) });
  return w;
}

/** Three steps: two new tools, and the one that was there goes. */
const bundle = async (tx: ToolsChange) => {
  await tx.add({ as: 'main', package: given(yq) });
  await tx.add({ as: 'main', package: given(gh) });
  await tx.remove('jq', 'main');
  return 'done' as const;
};

const tools = (w: ReturnType<typeof world>) => Object.keys(w.installs.files.get(ID_A)?.tools ?? {}).toSorted();
const stored = (w: ReturnType<typeof world>) => [...w.packages.stored.keys()].toSorted();

describe('a change to a project’s tools is all or nothing', () => {
  test('three steps make one write, each step seeing the ones before it', async () => {
    const w = await withJq();
    const writes = w.installs.writes;
    await w.service.change('ferretry', async tx => {
      await tx.add({ as: 'work', package: given(yq) });
      await tx.add({ as: 'home', tool: 'yq' });
      await expect(tx.add({ as: 'home', tool: 'yq' })).rejects.toThrow('already installed');
      expect(await tx.remove('yq', 'work')).toMatchObject({ defaultNow: 'home', packageRemoved: false });
      expect(await tx.remove('jq', 'main')).toMatchObject({ packageRemoved: true });
      expect(w.installs.writes).toBe(writes);
      expect(stored(w)).toEqual(['jq', 'yq']);
    });
    expect(w.installs.writes).toBe(writes + 1);
    expect(tools(w)).toEqual(['yq']);
    expect(stored(w)).toEqual(['yq']);
  });

  test('a throw part way through writes nothing and leaves no package behind', async () => {
    const w = await withJq();
    const file = structuredClone(w.installs.files.get(ID_A));
    const writes = w.installs.writes;
    await expect(
      w.service.change('ferretry', async tx => {
        await tx.add({ as: 'main', package: given(yq) });
        await tx.add({ as: 'main', tool: 'nothing-of-this-name' });
        await tx.remove('jq', 'main');
      }),
    ).rejects.toThrow('has been added yet');
    expect(w.installs.writes).toBe(writes);
    expect(w.installs.files.get(ID_A)).toEqual(file as never);
    expect(stored(w)).toEqual(['jq']);
  });

  test('a crash just before the write leaves the old tools, and the leftovers are swept', async () => {
    const w = await withJq();
    w.installs.crash = 'before';
    void w.service.change('ferretry', bundle);
    await settle();
    expect(tools(w)).toEqual(['jq']);
    expect(stored(w)).toEqual(['gh', 'jq', 'yq']);
    const again = w.restart();
    await again.add({ project: 'ferretry', as: 'second', tool: 'jq' });
    expect(tools(w)).toEqual(['jq']);
    expect(stored(w)).toEqual(['jq']);
  });

  test('a crash just after the write leaves the new tools, and the removed one’s package is swept', async () => {
    const w = await withJq();
    w.installs.crash = 'after';
    void w.service.change('ferretry', bundle);
    await settle();
    expect(tools(w)).toEqual(['gh', 'yq']);
    expect(stored(w)).toEqual(['gh', 'jq', 'yq']);
    const again = w.restart();
    await again.add({ project: 'ferretry', as: 'second', tool: 'gh' });
    expect(tools(w)).toEqual(['gh', 'yq']);
    expect(stored(w)).toEqual(['gh', 'yq']);
  });

  test('a write held for the owner holds the whole change and says so once; its packages wait with it', async () => {
    const w = await withJq();
    const writes = w.installs.writes;
    w.installs.holdNext.add(ID_A);
    const answer = await w.service.change('ferretry', bundle);
    expect(answer).toMatchObject({ held: true, sentence: expect.stringContaining('waits for the owner') });
    expect(w.installs.writes).toBe(writes);
    expect(tools(w)).toEqual(['jq']);
    expect(stored(w)).toEqual(['gh', 'jq', 'yq']);
    await expect(w.service.change('ferretry', bundle)).rejects.toMatchObject({ status: 409 });
  });

  test('a package a change has not written yet is not swept, and is not swapped for another', async () => {
    const w = await withJq();
    const gate = Promise.withResolvers<void>();
    const holding = w.service.change('ferretry', async tx => {
      await tx.add({ as: 'main', package: given(yq) });
      await gate.promise;
    });
    await settle();
    await w.service.list();
    await w.service.add({ project: 'liftoff-infra', as: 'main', tool: 'jq' });
    expect(stored(w)).toEqual(['jq', 'yq']);
    await expect(
      w.service.add({ project: 'liftoff-infra', as: 'main', package: given(plain('yq', { title: 'another' })) }),
    ).rejects.toThrow('different package');
    gate.resolve();
    await holding;
    expect(tools(w)).toEqual(['jq', 'yq']);
  });

  test('a change that changes nothing writes nothing', async () => {
    const w = await withJq();
    const writes = w.installs.writes;
    expect(await w.service.change('ferretry', async () => 'looked')).toBe('looked');
    await w.service.use({ tool: 'jq', install: 'main' });
    expect(w.installs.writes).toBe(writes);
  });
});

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

describe('an install put back as it was', () => {
  test('keeps its sign-in state and added date, dropping a setup-none synthetic sign-in date', async () => {
    const w = await withJq();
    const was = { signIn: 'ok', addedAt: '2026-01-01T00:00:00.000Z', signedInAt: '2026-01-02T00:00:00.000Z' } as const;
    await w.service.change('ferretry', async tx => {
      await tx.remove('jq', 'main');
      await tx.add({ as: 'main', package: given(jq) }, { exactSecrets: true, keep: was as never });
      await tx.add({ as: 'other', tool: 'jq' }, { keep: { signIn: 'needed', addedAt: was.addedAt as never } });
    });
    const installs = w.installs.files.get(ID_A)?.tools['jq']?.installs;
    expect(installs?.['main']).toEqual({ secrets: {}, signIn: was.signIn, addedAt: was.addedAt } as never);
    expect(installs?.['other']).toEqual({ secrets: {}, signIn: 'needed', addedAt: was.addedAt } as never);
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

describe('the staged default choice', () => {
  test('chooses and clears a default in the one project write, and refuses a missing tool or install', async () => {
    const w = await withJq();
    await w.service.add({ project: ID_A, tool: 'jq', as: 'work' });
    const writes = w.installs.writes;
    await w.service.change(ID_A, async tx => {
      await expect(tx.use('missing', undefined)).rejects.toThrow('not installed');
      await expect(tx.use('jq', 'missing')).rejects.toThrow('not installed');
      await tx.use('jq', 'work');
      await tx.use('jq', undefined);
    });
    expect(w.installs.writes).toBe(writes + 1);
    expect(w.installs.files.get(ID_A)!.tools['jq']!.default).toBeUndefined();
  });

  test('a later failure leaves the person’s default unchanged', async () => {
    const w = await withJq();
    const writes = w.installs.writes;
    await expect(
      w.service.change(ID_A, async tx => {
        await tx.use('jq', undefined);
        throw new Error('later bundle part failed');
      }),
    ).rejects.toThrow('later bundle part failed');
    expect(w.installs.writes).toBe(writes);
    expect(w.installs.files.get(ID_A)!.tools['jq']!.default).toBe('main');
  });
});
