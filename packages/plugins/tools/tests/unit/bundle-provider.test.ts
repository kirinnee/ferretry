import { describe, expect, test } from 'bun:test';
import { approval, bindings, bundle, bundleWorld, part, target } from './bundle-support.ts';
import { ID_A, ID_B, NOW, manifest, skill } from './support.ts';

describe('tool bundles through the common installer', () => {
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
