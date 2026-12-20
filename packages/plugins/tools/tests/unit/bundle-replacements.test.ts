import { expect, test } from 'bun:test';
import { ToolsRefused } from '../../daemon/lib/ports.ts';
import { ID_A, PROJECTS } from './support.ts';
import { approval, bindings, bundle, bundleWorld, part, target } from './bundle-support.ts';

const nextApproval = {
  ...approval,
  provenance: { ...approval.provenance, version: 2, digest: `sha256:${'1'.repeat(64)}` },
};
const changed = (mode: 'pin' | 'skill' | 'both') => {
  const payload = bundle();
  if (mode !== 'skill')
    payload.tools[0]!.manifest.flake = {
      ref: `github:example/aws-login/${'a'.repeat(40)}`,
      lock: `sha256-${'B'.repeat(43)}=`,
    };
  if (mode !== 'pin') payload.tools[0]!.skill[0]!.content = '# New AWS instructions\n';
  return { ...part(payload), payload };
};
const installed = async () => {
  const w = bundleWorld();
  const first = part();
  const operation = await w.provider.prepare({ part: first, target, previous: undefined });
  const state = await operation.apply(approval);
  return { ...w, previous: { part: first, target, state } };
};
const bytes = async (w: Awaited<ReturnType<typeof installed>>) => ({
  manifest: (await w.packages.read('aws'))!.package,
  skill: await w.packages.skill('aws'),
});

for (const mode of ['pin', 'skill', 'both'] as const) {
  test(`a bundle replaces ${mode} through one project write, and rollback restores old package and install`, async () => {
    const w = await installed();
    const before = await bytes(w);
    const oldInstall = structuredClone(w.installs.files.get(ID_A)!.tools.aws!.installs.work);
    const next = changed(mode);
    const operation = await w.provider.prepare({ part: next, target, previous: w.previous });
    const writes = w.installs.writes;
    await operation.apply(nextApproval);
    expect(w.installs.writes).toBe(writes + 1);
    expect(await bytes(w)).toEqual({ manifest: next.payload.tools[0]!.manifest, skill: next.payload.tools[0]!.skill });
    expect(w.installs.files.get(ID_A)!.tools.aws!.packageRevision).toMatch(/^[0-9a-f]{64}$/u);
    expect(w.installs.files.get(ID_A)!.tools.aws!.installs.work!.addedAt).toBe(oldInstall!.addedAt);
    await operation.rollback();
    expect(await bytes(w)).toEqual(before);
    expect(w.installs.files.get(ID_A)!.tools.aws!.installs.work).toEqual(oldInstall);
  });
  test(`a ${mode} replacement names another project and writes nothing`, async () => {
    const w = await installed();
    await w.service.add({ project: 'liftoff-infra', tool: 'aws', as: 'work', secrets: bindings });
    const before = structuredClone([...w.installs.files]);
    const old = await bytes(w);
    const writes = w.installs.writes;
    const operation = await w.provider.prepare({ part: changed(mode), target, previous: w.previous });
    await expect(operation.apply(nextApproval)).rejects.toThrow(
      'cloud-tools wants a newer aws, but project liftoff-infra uses aws too. Remove it there first, or keep this version.',
    );
    expect([...w.installs.files]).toEqual(before);
    expect(await bytes(w)).toEqual(old);
    expect(w.installs.writes).toBe(writes);
  });
}

test('a failed project write restores old bytes; a standalone add over an installed tool stays refused', async () => {
  const w = await installed();
  const before = await bytes(w);
  const file = structuredClone(w.installs.files.get(ID_A));
  w.installs.refuse = new ToolsRefused(409, 'project write failed');
  const operation = await w.provider.prepare({ part: changed('both'), target, previous: w.previous });
  await expect(operation.apply(nextApproval)).rejects.toThrow('project write failed');
  expect(await bytes(w)).toEqual(before);
  expect(w.installs.files.get(ID_A)).toEqual(file);
  w.installs.refuse = undefined;
  await expect(
    w.service.add({
      project: 'ferretry',
      as: 'other',
      package: { manifest: changed('both').payload.tools[0]!.manifest, skill: changed('both').payload.tools[0]!.skill },
      secrets: bindings,
    }),
  ).rejects.toThrow('already added with a different package');
});

for (const committed of [false, true])
  test(`a crash ${committed ? 'after' : 'before'} the project write reads a complete revision on the next service`, async () => {
    const w = await installed();
    const before = await bytes(w);
    const write = w.installs.write.bind(w.installs);
    w.packages.failSettle = true;
    w.installs.write = async (...args) => {
      if (committed) await write(...args);
      throw new Error('simulated process crash');
    };
    const next = changed('both');
    const operation = await w.provider.prepare({ part: next, target, previous: w.previous });
    await expect(operation.apply(nextApproval)).rejects.toThrow('simulated process crash');
    expect(await bytes(w)).toEqual(
      committed ? { manifest: next.payload.tools[0]!.manifest, skill: next.payload.tools[0]!.skill } : before,
    );
    w.installs.write = write;
    w.packages.failSettle = false;
    const restarted = w.restart();
    await restarted.change(ID_A, async () => {});
    expect(w.packages.replacements.size).toBe(0);
    expect(await bytes(w)).toEqual(
      committed ? { manifest: next.payload.tools[0]!.manifest, skill: next.payload.tools[0]!.skill } : before,
    );
  });

test('a held replacement leaves old bytes in effect until owner confirmation, then selects the approved bytes', async () => {
  const w = await installed();
  const before = await bytes(w);
  let proposed: Parameters<typeof w.installs.write>[1];
  const write = w.installs.write.bind(w.installs);
  w.installs.write = async (...args) => {
    proposed = structuredClone(args[1]);
    return await write(...args);
  };
  w.installs.holdNext.add(ID_A);
  const next = changed('both');
  const operation = await w.provider.prepare({ part: next, target, previous: w.previous });
  await expect(operation.apply(nextApproval)).rejects.toThrow('waits for the owner');
  expect(await bytes(w)).toEqual(before);
  await expect(w.service.add({ project: 'liftoff-infra', as: 'work', tool: 'aws', secrets: bindings })).rejects.toThrow(
    'waits for the owner',
  );
  w.installs.files.set(ID_A, proposed!);
  w.installs.heldProjects.delete(ID_A);
  expect(await bytes(w)).toEqual({ manifest: next.payload.tools[0]!.manifest, skill: next.payload.tools[0]!.skill });
  await w.restart().change(ID_A, async () => {});
  expect(w.packages.replacements.size).toBe(0);
});

test('a different project with a held edit is named and no replacement is staged', async () => {
  const w = await installed();
  w.installs.heldProjects.add(PROJECTS[1]!.id);
  const old = await bytes(w);
  const writes = w.installs.writes;
  const operation = await w.provider.prepare({ part: changed('both'), target, previous: w.previous });
  await expect(operation.apply(nextApproval)).rejects.toThrow('project liftoff-infra has a held edit');
  expect(await bytes(w)).toEqual(old);
  expect(w.installs.writes).toBe(writes);
  expect(w.packages.replacements.size).toBe(0);
});

test('an install pending in another project blocks package replacement before either file is changed', async () => {
  const w = await installed();
  let release!: () => void;
  let entered!: () => void;
  const writing = new Promise<void>(resolve => {
    entered = resolve;
  });
  const write = w.installs.write.bind(w.installs);
  w.installs.write = async (...args) => {
    entered();
    return await write(...args);
  };
  w.installs.pause = new Promise<void>(resolve => {
    release = resolve;
  });
  const pending = w.service.add({ project: 'liftoff-infra', tool: 'aws', as: 'work', secrets: bindings });
  await writing;
  const before = await bytes(w);
  const writes = w.installs.writes;
  try {
    const operation = await w.provider.prepare({ part: changed('both'), target, previous: w.previous });
    await expect(operation.apply(nextApproval)).rejects.toThrow('project liftoff-infra has a change waiting on aws');
    expect(await bytes(w)).toEqual(before);
    expect(w.installs.writes).toBe(writes);
  } finally {
    release();
    await pending;
    w.installs.pause = undefined;
  }
});

test('another bundle with a different package pin names the pin clash, without suggesting an individual undo', async () => {
  const w = await installed();
  const before = structuredClone(w.installs.files.get(ID_A));
  const next = await w.provider.prepare({ part: changed('pin'), target, previous: undefined });
  await expect(
    next.apply({ ...nextApproval, provenance: { ...nextApproval.provenance, itemId: `itm_${'D'.repeat(22)}` } }),
  ).rejects.toThrow('Tool aws runs');
  expect(w.installs.files.get(ID_A)).toEqual(before);
});

test('another project cannot add from an active replacement before its selecting write lands', async () => {
  const w = await installed();
  const before = await bytes(w);
  let release!: () => void;
  let entered!: () => void;
  const writing = new Promise<void>(resolve => {
    entered = resolve;
  });
  const write = w.installs.write.bind(w.installs);
  w.installs.pause = new Promise<void>(resolve => {
    release = resolve;
  });
  w.installs.write = async (...args) => {
    entered();
    return await write(...args);
  };
  const operation = await w.provider.prepare({ part: changed('both'), target, previous: w.previous });
  const pending = operation.apply(nextApproval);
  await writing;
  const writes = w.installs.writes;
  try {
    await expect(
      w.service.add({ project: 'liftoff-infra', tool: 'aws', as: 'work', secrets: bindings }),
    ).rejects.toThrow("aws waits for project ferretry's package change; try again when it ends");
    expect(await bytes(w)).toEqual(before);
    expect(w.installs.writes).toBe(writes);
    expect(w.installs.files.has(PROJECTS[1]!.id)).toBe(false);
  } finally {
    release();
    await pending;
    w.installs.pause = undefined;
  }
});

test('a store without atomic replacement refuses before changing any installed bytes', async () => {
  const w = await installed();
  const before = await bytes(w);
  const file = structuredClone(w.installs.files.get(ID_A));
  const writes = w.installs.writes;
  Object.defineProperty(w.packages, 'stageReplacement', { value: undefined, configurable: true });
  const operation = await w.provider.prepare({ part: changed('both'), target, previous: w.previous });
  await expect(operation.apply(nextApproval)).rejects.toThrow('This package store cannot replace a bundle atomically');
  expect(await bytes(w)).toEqual(before);
  expect(w.installs.files.get(ID_A)).toEqual(file);
  expect(w.installs.writes).toBe(writes);
});
