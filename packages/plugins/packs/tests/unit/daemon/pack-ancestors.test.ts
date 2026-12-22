import { describe, it } from 'bun:test';
import type { FerretState, FerretSummary, SitrepLine } from '@ferretry/core-ferrets/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { PackTableSchema } from '../../../contract/index.ts';
import { packAncestors, readPackTable, SPEND_HIDDEN_WHY } from '../../../daemon/lib/table.ts';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;
const id = (value: string): FerretSummary['id'] => value as FerretSummary['id'];

const ferret = (
  name: string,
  extra: Partial<Omit<FerretSummary, 'id'>> & { readonly state?: FerretState } = {},
): FerretSummary => ({
  id: id(name),
  name,
  role: 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'working',
  createdAt: at(300),
  stateAt: at(1),
  ...extra,
});

// grand → lead → helper → leaf: the table is asked for `helper`, so `lead` and `grand` are above it and `leaf` below.
const GRAND = ferret('grand', { role: 'lead' });
const LEAD = ferret('lead', { parent: id('grand') });
const HELPER = ferret('helper', { parent: id('lead') });
const LEAF = ferret('leaf', { parent: id('helper') });
const ALL = [GRAND, LEAD, HELPER, LEAF];

const SAID: readonly SitrepLine[] = [{ kind: 'note', text: 'the parent said this', at: at(2) }];

describe('packAncestors', () => {
  it('should list the ferrets above the asked one, oldest first', () => {
    should(packAncestors(ALL, HELPER).map(row => row.id)).deepEqual(['grand', 'lead']);
  });
  it('should be empty for a ferret nobody started', () => {
    should(packAncestors(ALL, GRAND)).deepEqual([]);
  });
  it('should stop at a parent that is no longer held, keeping what it found below it', () => {
    should(packAncestors([LEAD, HELPER], HELPER).map(row => row.id)).deepEqual(['lead']);
  });
  it('should end on a parent loop instead of walking it for ever', () => {
    const a = ferret('a', { parent: id('b') });
    const b = ferret('b', { parent: id('a') });
    should(packAncestors([a, b], a).map(row => row.id)).deepEqual(['b']);
  });
  it('should cut the chain at the first ferret the caller may not see, so what is left is unbroken down to the asked one', () => {
    // `grand` is refused, `lead` (nearer) is allowed: lead stays, grand goes.
    should(packAncestors(ALL, HELPER, ancestor => ancestor !== 'grand').map(row => row.id)).deepEqual(['lead']);
    // `lead` is refused: nothing above it is shown either, even a ferret the caller may see.
    should(packAncestors(ALL, HELPER, ancestor => ancestor !== 'lead')).deepEqual([]);
  });
});

describe('readPackTable ancestors', () => {
  const read = async (extra: Partial<Parameters<typeof readPackTable>[0]> = {}) =>
    await readPackTable({
      root: HELPER,
      ferrets: ALL,
      sitrep: async () => ({ lines: SAID, blockers: 0 }),
      redact: async texts => texts,
      nowMs: NOW,
      ...extra,
    });

  it('should give the ferrets above the asked one as rows with how far above they are, outside rows and self', async () => {
    // Act
    const table = await read();

    // Assert
    should((table.ancestors ?? []).map(row => [row.id, row.above])).deepEqual([
      ['grand', 2],
      ['lead', 1],
    ]);
    should(table.self?.id).equal('helper');
    should(table.rows.map(row => row.id)).deepEqual(['leaf']);
    should(PackTableSchema.safeParse(table).success).be.true();
  });

  it('should send no ancestors key at all for a ferret nobody started', async () => {
    const table = await read({ root: GRAND });
    should('ancestors' in table).be.false();
  });

  it('should send names, ids and states of an ancestor but never its words', async () => {
    // Act
    const table = await read();

    // Assert: the asked ferret and its helper may carry a report; a ferret above never does.
    should(table.self?.last?.text).equal('the parent said this');
    for (const row of table.ancestors ?? []) should(row.last).be.undefined();
    should((table.ancestors ?? []).map(row => row.name)).deepEqual(['grand', 'lead']);
  });

  it('should leave a caller out of an ancestor it may not touch: that row is not in the table at all', async () => {
    // Act: this caller may see `lead` but not `grand`.
    const table = await read({ mayShowAbove: ancestor => ancestor !== 'grand' });

    // Assert
    should((table.ancestors ?? []).map(row => row.id)).deepEqual(['lead']);
    should(JSON.stringify(table)).not.containEql('grand');
  });

  it('should send no ancestors when the caller may see none of them', async () => {
    const table = await read({ mayShowAbove: () => false });
    should('ancestors' in table).be.false();
  });

  it('should hide the spend of an ancestor the caller may not read, and never ask Usage about it', async () => {
    // Arrange
    const asked: string[] = [];

    // Act: a ferret reads its lineage's spend only (itself and below), as Usage's reach says.
    const table = await read({
      mayReadSpend: ferretId => ferretId === 'helper' || ferretId === 'leaf',
      spend: async ids => {
        asked.push(...ids);
        return new Map();
      },
    });

    // Assert
    should(asked.sort()).deepEqual(['helper', 'leaf']);
    for (const row of table.ancestors ?? []) {
      should(row.spendHidden).be.true();
      should(row.spend).be.undefined();
      should(row.spendWhy).equal(SPEND_HIDDEN_WHY);
    }
  });

  it('should not spend the pack’s excerpt budget on a ferret above', async () => {
    // Act: room for exactly the asked ferret's own report.
    const table = await readPackTable(
      {
        root: HELPER,
        ferrets: ALL,
        sitrep: async () => ({ lines: SAID, blockers: 0 }),
        redact: async texts => texts,
        nowMs: NOW,
      },
      { concurrency: 4, excerptRows: 2, endedRows: 0, textBytes: 1024, rowBytes: 1024 },
    );

    // Assert: self and leaf got theirs; the ancestors never took one.
    should(table.self?.last).not.be.undefined();
    should(table.rows[0]?.last).not.be.undefined();
    for (const row of table.ancestors ?? []) should(row.last).be.undefined();
  });

  it('should show an ended ancestor, marked ended, however long ago it ended', async () => {
    const old = ferret('lead', { parent: id('grand'), state: 'stopped', stateAt: at(60 * 24 * 5) });
    const table = await read({ ferrets: [GRAND, old, HELPER, LEAF] });
    const lead = (table.ancestors ?? []).find(row => row.id === 'lead');
    should(lead?.state).equal('ended');
    should(lead?.endedAt).not.be.undefined();
  });
});

describe('readPackTable ancestors: the oldest one the caller may see', () => {
  it('names no parent it was not shown: the id of a hidden ferret is not in the table', async () => {
    const table = await readPackTable({
      root: HELPER,
      ferrets: ALL,
      sitrep: async () => ({ lines: [], blockers: 0 }),
      redact: async texts => texts,
      mayShowAbove: ancestor => ancestor !== 'grand',
      nowMs: NOW,
    });
    const lead = (table.ancestors ?? []).find(row => row.id === 'lead');
    should(lead).not.be.undefined();
    should(lead?.parent).be.undefined();
    should(JSON.stringify(table)).not.containEql('grand');
  });
  it('keeps the parent link between two ancestors that are both shown', async () => {
    const table = await readPackTable({
      root: HELPER,
      ferrets: ALL,
      sitrep: async () => ({ lines: [], blockers: 0 }),
      redact: async texts => texts,
      nowMs: NOW,
    });
    should((table.ancestors ?? []).map(row => row.parent)).deepEqual([undefined, 'grand']);
  });
});

describe('readPackTable ancestors: a sitrep that cannot be read', () => {
  it('still lists the ancestor, as one with no card, PR or open ask, and the rest of the table is whole', async () => {
    const table = await readPackTable({
      root: HELPER,
      ferrets: ALL,
      sitrep: async ferretId => {
        if (ferretId === 'lead') throw new Error('sitrep unreadable');
        return { lines: [], blockers: 0 };
      },
      redact: async texts => texts,
      nowMs: NOW,
    });
    const lead = (table.ancestors ?? []).find(row => row.id === 'lead');
    should(lead?.state).equal('running');
    should(lead?.task).be.undefined();
    should(lead?.pr).be.undefined();
    should(table.rows.map(row => row.id)).deepEqual(['leaf']);
  });
});
