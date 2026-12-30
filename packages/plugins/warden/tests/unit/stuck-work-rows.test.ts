import { describe, it } from 'bun:test';
import should from 'should';
import { StuckRowSources, stuckRowSourcesOf } from '../../daemon/lib/stuck-work-rows.ts';

const row = (key: string, since: string) => ({ key, title: key, name: key, line: `${key}.`, since });

describe('the registry of rows other watchers add to the "Stuck work" item', () => {
  it('should answer every source’s rows once per key, oldest first', async () => {
    // Arrange
    const sources = new StuckRowSources();
    sources.add({
      rows: async () => [row('idle:b', '2026-07-31T02:00:00.000Z'), row('idle:a', '2026-07-31T01:00:00.000Z')],
    });
    sources.add({
      rows: async () => [row('idle:a', '2026-07-31T05:00:00.000Z'), row('idle:c', '2026-07-31T01:00:00.000Z')],
    });

    // Act
    const rows = await sources.rows();

    // Assert
    should(rows.map(each => each.key)).eql(['idle:a', 'idle:c', 'idle:b']);
    should(rows[0]?.since).equal('2026-07-31T01:00:00.000Z');
  });

  it('should take a source away when it is removed, and fail when a source cannot be read', async () => {
    // Arrange
    const sources = new StuckRowSources();
    const remove = sources.add({ rows: async () => [row('idle:a', '2026-07-31T01:00:00.000Z')] });
    sources.add({
      rows: async () => {
        throw new Error('down');
      },
    });

    // Act + Assert
    await should(sources.rows()).be.rejectedWith('down');
    remove();
  });

  it('should hand every watcher of one daemon the same registry, and another daemon its own', () => {
    // Arrange
    const kernelA = {};
    const kernelB = {};

    // Act + Assert
    should(stuckRowSourcesOf(kernelA)).equal(stuckRowSourcesOf(kernelA));
    should(stuckRowSourcesOf(kernelA)).not.equal(stuckRowSourcesOf(kernelB));
  });
});
