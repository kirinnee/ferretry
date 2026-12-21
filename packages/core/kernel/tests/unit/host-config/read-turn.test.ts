import { expect, test } from 'bun:test';
import { configHarness, loginsDef, updatesDef } from './support.ts';

test('a read turn checks all other effective config references without exposing their values', async () => {
  const h = configHarness();
  await h.files.write('updates', updatesDef, undefined, 'apiKey: ${secret:OWN_KEY}\n', { confirmedLoosening: true });
  await h.files.write('logins', loginsDef, 'demo', 'model: ${secret:OTHER_KEY}\n', { confirmedLoosening: true });
  await h.files.port('updates').withFile!(updatesDef, async (_snapshot, _revision, referencedElsewhere) => {
    expect(referencedElsewhere!('OWN_KEY')).toBe(false);
    expect(referencedElsewhere!('OTHER_KEY')).toBe(true);
    expect(referencedElsewhere!('UNRELATED_KEY')).toBe(false);
  });
});

test('a read turn pins the effective revision through its asynchronous work and queues activation', async () => {
  // Arrange
  const h = configHarness();
  const first = await h.files.write('updates', updatesDef, undefined, 'limit: 5\n');
  const port = h.files.port('updates');
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  // Act
  const reading = port.withFile!(updatesDef, async (snapshot, revision) => {
    expect(snapshot).toEqual({ limit: 5 });
    expect(first.kind === 'applied' && revision).toBe(first.kind === 'applied' ? first.etag : '');
    entered.resolve();
    await release.promise;
    expect(port.file(updatesDef)).toEqual({ limit: 5 });
    return 'finished';
  });
  await entered.promise;
  const write = h.files.write('updates', updatesDef, undefined, 'limit: 4\n');
  release.resolve();
  // Assert
  expect(await reading).toBe('finished');
  expect((await write).kind).toBe('applied');
  expect(port.file(updatesDef)).toEqual({ limit: 4 });
});

test('a read turn refuses queue re-entry loudly, and its failure releases activation', async () => {
  // Arrange
  const h = configHarness();
  const port = h.files.port('updates');
  // Act + Assert
  await expect(
    port.withFile!(updatesDef, async () => await port.write(updatesDef, undefined, 'limit: 4\n')),
  ).rejects.toThrow('config read turn');
  expect((await port.write(updatesDef, undefined, 'limit: 4\n')).kind).toBe('written');
});

test('read snapshots cannot change authority; an absent file has no effective revision and another plugin is refused', async () => {
  // Arrange
  const h = configHarness();
  const port = h.files.port('updates');
  // Act + Assert
  expect(await port.withFile!(updatesDef, async (snapshot, revision) => [snapshot, revision])).toEqual([
    undefined,
    'absent',
  ]);
  await h.files.write('updates', updatesDef, undefined, 'limit: 4\n');
  await port.withFile!(updatesDef, async snapshot => {
    if (snapshot !== undefined) snapshot.limit = 99;
  });
  expect(port.file(updatesDef)?.limit).toBe(4);
  await expect(h.files.port('another-plugin').withFile!(updatesDef, async () => undefined)).rejects.toThrow(
    'did not declare',
  );
  await expect(
    port.withFile!(updatesDef, async () => await port.withFile!(updatesDef, async () => undefined)),
  ).rejects.toThrow('config read turn');
});
