import { describe, expect, test } from 'bun:test';
import { approval, bindings, bundle, bundleWorld, part, target } from './bundle-support.ts';
import { ID_A, ID_B, NOW, manifest, skill } from './support.ts';

describe('tool bundles through the common installer', () => {
  test.each(['none', 'same', 'different', 'bindings'] as const)(
    'bundle updates preserve only compatible authenticated sign-in dates: %s',
    async mode => {
      const subject = bundleWorld();
      const first = bundle();
      if (mode === 'none') first.tools[0]!.manifest.setup = { kind: 'none' };
      const firstPart = part(first);
      const prepared = await subject.provider.prepare({ part: firstPart, target, previous: undefined });
      const state = await prepared.apply(approval);
      const install = subject.installs.files.get(ID_A)!.tools.aws!.installs.work!;
      install.signIn = 'ok';
      install.signedInAt = NOW;
      const next = bundle();
      next.tools[0]!.manifest.describe = 'Updated tool';
      if (mode === 'different') next.tools[0]!.manifest.setup = { kind: 'token' };
      const update = await subject.provider.prepare({
        part: part(next),
        target,
        previous: { part: firstPart, target, state },
      });
      await update.apply(
        mode === 'bindings' ? { ...approval, bindings: { ...bindings, AWS_PROFILE: 'SECOND_PROFILE' } } : approval,
      );
      const result = subject.installs.files.get(ID_A)!.tools.aws!.installs.work!;
      expect(result.signedInAt).toBe(mode === 'same' ? NOW : undefined);
      expect(result.signIn).toBe(mode === 'same' ? 'ok' : 'needed');
    },
  );
  test('public provenance is refused before any build or write', async () => {
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const before = await subject.contents();
    await expect(
      prepared.apply({
        ...approval,
        provenance: {
          source: 'public',
          url: 'https://example.org/tools',
          namespace: 'example.org',
          revision: '1.2.3',
          signedByPerson: false,
          sourceKey: 'public-tools',
          kind: 'tool',
          name: 'cloud-tools',
          digest: `sha256:${'0'.repeat(64)}`,
        },
      }),
    ).rejects.toThrow('A tool can only come from a signed registry item. Nothing was written.');
    expect(subject.log).toEqual([]);
    expect(subject.installs.writes).toBe(0);
    expect(await subject.contents()).toEqual(before);
  });
  test('preparation reads only; all tools, skills and mapped names install in one project write', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    expect(subject.log).toEqual([]);
    expect(subject.packages.stored.size).toBe(0);
    expect(prepared.view.placeholders).toEqual(['AWS_PROFILE', 'AWS_SSO_START_URL']);
    // Act
    const state = await prepared.apply(approval);
    // Assert
    expect(subject.log).toEqual(['build', 'change', 'add:aws', 'add:cloud']);
    expect(subject.installs.writes).toBe(1);
    expect(subject.installs.files.get(ID_B)).toBeUndefined();
    expect(subject.packages.stored.size).toBe(2);
    expect(subject.installs.files.get(ID_A)?.tools.aws?.installs.work?.secrets).toEqual({
      AWS_SSO_START_URL: '${secret:WORK_START}',
      AWS_PROFILE: '${secret:WORK_PROFILE}',
    });
    expect(state).toHaveProperty('owner');
    expect(state).toHaveProperty('contents');
  });

  test.each(['build', 'add'] as const)('a %s failure commits no install or skill from the bundle', async failure => {
    // Arrange
    const subject = bundleWorld();
    const before = await subject.contents();
    subject.fail(failure === 'add' ? { add: 'cloud' } : { build: true });
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    // Act / Assert
    await expect(prepared.apply(approval)).rejects.toThrow();
    await prepared.rollback();
    expect(await subject.contents()).toEqual(before);
    expect(subject.installs.writes).toBe(0);
  });

  test('an interrupted install retried with exact files, pins and bindings completes without a second write', async () => {
    // Arrange: the first tool-file write succeeded; no registry receipt was recorded.
    const subject = bundleWorld();
    const first = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await first.apply(approval);
    const before = await subject.contents();
    // Act
    const retry = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await retry.apply(approval);
    await retry.rollback(); // A retry owns no new files.
    // Assert
    expect(await subject.contents()).toEqual(before);
    expect(subject.installs.writes).toBe(1);
  });

  test('a failed registry write rolls back a fresh bundle in one project write; rollback is idempotent', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    // Act
    await prepared.rollback();
    await prepared.apply(approval);
    await prepared.rollback();
    await prepared.rollback();
    // Assert
    expect(subject.installs.writes).toBe(2);
    expect(subject.installs.files.has(ID_A)).toBe(false);
    expect(subject.packages.stored.size).toBe(0);
  });

  test('optional null binding is omitted, required null or missing binding is refused before builds', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    // Act / Assert
    await expect(prepared.apply({ ...approval, bindings: {} })).rejects.toThrow('Choose a secret name');
    await expect(prepared.apply({ ...approval, bindings: { ...bindings, AWS_SSO_START_URL: null } })).rejects.toThrow(
      'Choose a secret name',
    );
    expect(subject.log).toEqual([]);
    await prepared.apply({ ...approval, bindings: { ...bindings, AWS_PROFILE: null } });
    expect(subject.installs.files.get(ID_A)?.tools.aws?.installs.work?.secrets).toEqual({
      AWS_SSO_START_URL: '${secret:WORK_START}',
    });
  });

  test('the owner holds the entire change once, and no bundle installs become active', async () => {
    // Arrange
    const subject = bundleWorld();
    subject.installs.holdNext.add(ID_A);
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    // Act / Assert
    await expect(prepared.apply(approval)).rejects.toThrow('waits for the owner');
    await prepared.rollback();
    expect(subject.installs.files.has(ID_A)).toBe(false);
    expect(subject.installs.writes).toBe(0);
  });

  test('a foreign same-name tool, local skill edit, changed mapping or changed project pin is refused', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await prepared.apply(approval);
    const before = await subject.contents();
    // Act / Assert
    const remapped = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await expect(
      remapped.apply({ ...approval, bindings: { ...bindings, AWS_PROFILE: 'SOMEONE_ELSE' } }),
    ).rejects.toThrow('different secret names');
    subject.packages.stored.set('aws', { package: manifest({ title: 'Different tool' }), skill: skill() });
    const foreign = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await expect(foreign.apply(approval)).rejects.toThrow('differs');
    subject.packages.stored.set('aws', {
      package: manifest(),
      skill: [{ path: 'SKILL.md', content: 'Edited locally' }],
    });
    const edited = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await expect(edited.apply(approval)).rejects.toThrow('differs');
    expect(subject.installs.files.get(ID_A)).toEqual(before.project!);
  });

  test('a stale project review and invalid target or part kind write nothing', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    subject.installs.files.set(ID_A, { tools: {} });
    // Act / Assert
    await expect(prepared.apply(approval)).rejects.toThrow('changed after review');
    await expect(
      subject.provider.prepare({ part: part(), target: { scope: 'machine' }, previous: undefined }),
    ).rejects.toThrow('per project');
    await expect(
      subject.provider.prepare({ part: part(), target: { ...target, projectRoot: '/missing' }, previous: undefined }),
    ).rejects.toThrow('Register');
    await expect(
      subject.provider.prepare({ part: { ...part(), kind: 'harness' }, target, previous: undefined }),
    ).rejects.toThrow('not a tool bundle');
    await expect(
      subject.provider.prepare({ part: { ...part(), payload: { tools: [] } }, target, previous: undefined }),
    ).rejects.toThrow('invalid manifest');
  });

  test('removal commits once, and retry after an interrupted registry removal finds everything already absent', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const receipt = { part: part(), target, state };
    // Act
    const removal = await subject.provider.prepareRemove(receipt);
    await removal.apply();
    const retry = await subject.provider.prepareRemove(receipt);
    await retry.apply();
    await retry.rollback();
    // Assert
    expect(subject.installs.writes).toBe(2);
    expect(subject.packages.stored.size).toBe(0);
  });

  test('second-member removal failure leaves the whole prior bundle and removal rollback restores it', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const before = await subject.contents();
    const receipt = { part: part(), target, state };
    subject.fail({ remove: 'cloud' });
    const failing = await subject.provider.prepareRemove(receipt);
    // Act / Assert
    await expect(failing.apply()).rejects.toThrow('tool remove failed');
    await failing.rollback();
    expect(await subject.contents()).toEqual(before);
    subject.fail({});
    const removal = await subject.provider.prepareRemove(receipt);
    await removal.rollback();
    await removal.apply();
    await removal.rollback();
    expect(await subject.contents()).toEqual(before);
  });

  test('an interrupted update is retried without adding duplicate installs or removing preexisting members', async () => {
    // Arrange
    const subject = bundleWorld();
    const firstPart = part();
    const prepared = await subject.provider.prepare({ part: firstPart, target, previous: undefined });
    const state = await prepared.apply(approval);
    const previous = { part: firstPart, target, state };
    const next = bundle();
    next.tools.push({ manifest: manifest({ name: 'extra' }), skill: skill(), as: 'work' });
    const nextPart = part(next);
    // Act
    const update = await subject.provider.prepare({ part: nextPart, target, previous });
    await update.apply(approval);
    const beforeRetry = await subject.contents();
    const retry = await subject.provider.prepare({ part: nextPart, target, previous });
    await retry.apply(approval);
    await retry.rollback();
    // Assert
    expect(await subject.contents()).toEqual(beforeRetry);
    expect(subject.installs.writes).toBe(2);
    expect(subject.packages.stored.size).toBe(3);
  });

  test('changed secret mappings are an atomic replacement; a foreign removal receipt is refused', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const previous = { part: part(), target, state };
    // Act
    const update = await subject.provider.prepare({ part: part(), target, previous });
    await update.apply({ ...approval, bindings: { ...bindings, AWS_PROFILE: 'SECOND_PROFILE' } });
    await update.rollback();
    // Assert
    expect(subject.installs.files.get(ID_A)?.tools.aws?.installs.work?.secrets.AWS_PROFILE).toBe(
      '${secret:WORK_PROFILE}',
    );
    await expect(subject.provider.prepareRemove({ ...previous, part: { ...part(), kind: 'harness' } })).rejects.toThrow(
      'does not own',
    );
    await expect(
      subject.provider.prepareRemove({ ...previous, target: { ...target, projectRoot: '/work/liftoff' } }),
    ).rejects.toThrow('another tool bundle');
  });

  test('held or refused rollback names the tools left behind', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    await prepared.apply(approval);
    subject.installs.holdNext.add(ID_A);
    // Act / Assert
    await expect(prepared.rollback()).rejects.toThrow('aws, cloud');
    expect(subject.installs.files.get(ID_A)?.tools.aws?.installs.work).toBeDefined();
  });

  test('failed registry removal preserves an earlier successful sign-in and its expiry timestamps', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const install = subject.installs.files.get(ID_A)!.tools.aws!.installs.work!;
    install.signIn = 'ok';
    install.signedInAt = NOW;
    install.addedAt = '2026-12-15T12:00:00.000Z' as typeof NOW;
    const before = await subject.contents();
    // Act
    const removal = await subject.provider.prepareRemove({ part: part(), target, state });
    await removal.apply();
    await removal.rollback();
    // Assert
    expect(await subject.contents()).toEqual(before);
  });

  test('an update retiring a tool is idempotent after the file commit; rollback retains the earlier members', async () => {
    // Arrange
    const subject = bundleWorld();
    const first = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await first.apply(approval);
    const previous = { part: part(), target, state };
    const next = bundle();
    next.tools.pop();
    const update = await subject.provider.prepare({ part: part(next), target, previous });
    // Act
    await update.apply(approval);
    const retry = await subject.provider.prepare({ part: part(next), target, previous });
    await retry.apply(approval);
    await retry.rollback();
    // Assert
    expect(subject.installs.files.get(ID_A)?.tools.cloud).toBeUndefined();
    expect(subject.installs.writes).toBe(2);
    await update.rollback();
    expect(subject.installs.files.get(ID_A)?.tools.cloud?.installs.work).toBeDefined();
  });

  test('foreign or edited receipt state is refused, and an entirely held removal changes no tool', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const receipt = { part: part(), target, state };
    // Act / Assert
    await expect(
      subject.provider.prepare({
        part: part(),
        target,
        previous: { ...receipt, state: { ...(state as object), owner: 'foreign' } },
      }),
    ).rejects.toThrow('another tool bundle');
    subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.secrets.AWS_PROFILE = '${secret:OTHER_PROFILE}';
    await expect(subject.provider.prepareRemove(receipt)).rejects.toThrow('edited here');
    subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.secrets.AWS_PROFILE = '${secret:WORK_PROFILE}';
    const removal = await subject.provider.prepareRemove(receipt);
    subject.installs.holdNext.add(ID_A);
    await expect(removal.apply()).rejects.toThrow('waits for the owner');
    await removal.rollback();
    expect(subject.installs.files.get(ID_A)?.tools.cloud?.installs.work).toBeDefined();
  });

  test('rollback refuses to replace a tool another act put back in the same slot', async () => {
    // Arrange
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    const removal = await subject.provider.prepareRemove({ part: part(), target, state });
    await removal.apply();
    await subject.service.add({ project: ID_A, as: 'work', package: { manifest: manifest(), skill: skill() } });
    // Act / Assert
    await expect(removal.rollback()).rejects.toThrow('tools left in this project');
    expect(subject.installs.files.get(ID_A)?.tools.aws?.installs.work).toBeDefined();
  });
});

describe('bundle ownership and project choices', () => {
  test.each(['person', 'other item'] as const)(
    'borrows an equal %s install without adopting or removing it',
    async owner => {
      const subject = bundleWorld();
      await subject.service.add({
        project: ID_A,
        as: 'work',
        package: { manifest: manifest(), skill: skill() },
        secrets: bindings,
      });
      if (owner === 'other item')
        subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.registry = {
          ...approval.provenance,
          itemId: `itm_${'D'.repeat(22)}`,
        };
      // Keep only the ownership fields, as the real persisted schema requires.
      const install = subject.installs.files.get(ID_A)!.tools.aws!.installs.work!;
      if (install.registry !== undefined) {
        const { publisher, registryId, itemId, digest } = install.registry;
        install.registry = { publisher, registryId, itemId, digest };
      }
      const original = structuredClone(install);
      const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
      expect(prepared.view.review.map(entry => entry.text).join(' ')).toContain('already here, yours stays');
      const state = await prepared.apply(approval);
      await (await subject.provider.prepareRemove({ part: part(), target, state })).apply();
      expect(subject.installs.files.get(ID_A)!.tools.aws!.installs.work).toEqual(original);
      expect(subject.installs.files.get(ID_A)!.tools.cloud).toBeUndefined();
    },
  );

  test('a new digest replaces only this item’s installs, retains addedAt and the chosen default, and retries without writing', async () => {
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    await subject.service.add({ project: ID_A, tool: 'aws', as: 'personal', secrets: bindings });
    await subject.service.use({ project: ID_A, tool: 'aws', install: 'personal' });
    subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.addedAt = '2026-12-15T12:00:00.000Z' as typeof NOW;
    const oldInstall = structuredClone(subject.installs.files.get(ID_A)!.tools.aws!.installs.work!);
    const nextApproval = { ...approval, provenance: { ...approval.provenance, digest: `sha256:${'1'.repeat(64)}` } };
    const previous = { part: part(), target, state };
    const update = await subject.provider.prepare({ part: part(), target, previous });
    await update.apply(nextApproval);
    const after = await subject.contents();
    expect(after.project!.tools.aws!.default).toBe('personal');
    expect(after.project!.tools.aws!.installs.work!.addedAt).toBe(oldInstall.addedAt);
    expect(after.project!.tools.aws!.installs.work!.registry?.digest).toBe(nextApproval.provenance.digest);
    const writes = subject.installs.writes;
    const retry = await subject.provider.prepare({ part: part(), target, previous });
    await retry.apply(nextApproval);
    await retry.rollback();
    expect(subject.installs.writes).toBe(writes);
    await update.rollback();
    expect(subject.installs.files.get(ID_A)!.tools.aws!.default).toBe('personal');
    expect(subject.installs.files.get(ID_A)!.tools.aws!.installs.work).toEqual(oldInstall);
  });

  test('an additional alias refuses a different effective project pin before writing', async () => {
    const subject = bundleWorld();
    const pinManifest = manifest({
      flake: { ref: `github:NixOS/nixpkgs/${'a'.repeat(40)}#aws`, lock: `sha256-${'A'.repeat(43)}=` },
    });
    await subject.service.add({
      project: ID_A,
      as: 'personal',
      package: { manifest: pinManifest, skill: skill() },
      secrets: bindings,
    });
    subject.installs.files.get(ID_A)!.tools.aws!.pin = {
      rev: 'b'.repeat(40),
      lock: `sha256-${'B'.repeat(43)}=`,
      version: '2',
    };
    const payload = { tools: [{ manifest: pinManifest, skill: skill(), as: 'work' }] };
    const prepared = await subject.provider.prepare({ part: part(payload), target, previous: undefined });
    const writes = subject.installs.writes;
    await expect(prepared.apply(approval)).rejects.toThrow(`github:NixOS/nixpkgs/${'b'.repeat(40)}#aws`);
    await expect(prepared.apply(approval)).rejects.toThrow(pinManifest.flake.ref);
    expect(subject.installs.writes).toBe(writes);
  });

  test('a wrapper owned by another project tool refuses the whole bundle with its owner', async () => {
    const subject = bundleWorld();
    await subject.service.add({
      project: ID_A,
      as: 'personal',
      package: { manifest: manifest({ name: 'other', bin: 'aws' }), skill: skill() },
      secrets: bindings,
    });
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const writes = subject.installs.writes;
    await expect(prepared.apply(approval)).rejects.toThrow('Program aws already belongs to tool other');
    expect(subject.installs.writes).toBe(writes);
    expect(subject.installs.files.get(ID_A)!.tools.aws).toBeUndefined();
  });

  test('removal rollback reads the latest default and sign-in state under the lock', async () => {
    const subject = bundleWorld();
    const prepared = await subject.provider.prepare({ part: part(), target, previous: undefined });
    const state = await prepared.apply(approval);
    await subject.service.add({ project: ID_A, tool: 'aws', as: 'personal', secrets: bindings });
    const removal = await subject.provider.prepareRemove({ part: part(), target, state });
    await subject.service.use({ project: ID_A, tool: 'aws', install: 'personal' });
    subject.installs.files.get(ID_A)!.tools.aws!.installs.work!.signIn = 'skipped';
    const before = await subject.contents();
    await removal.apply();
    await removal.rollback();
    expect(await subject.contents()).toEqual(before);
  });
});

test('the publisher check uses the installer parser without building or changing a project', async () => {
  const subject = bundleWorld();
  await subject.provider.check!(part());
  expect(subject.log).toEqual([]);
  expect(subject.installs.writes).toBe(0);
  await expect(subject.provider.check!({ ...part(), kind: 'plugin' })).rejects.toThrow('not a tool bundle');
  await expect(subject.provider.check!({ ...part(), payload: { tools: [], secrets: {} } })).rejects.toThrow(
    'invalid manifest',
  );
});
