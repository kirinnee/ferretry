import { describe, it } from 'bun:test';
import should from 'should';
import {
  activeCallsigns,
  availableCallsigns,
  DEFAULT_CALLSIGN_POOL,
  formatSessionTitle,
  normalizeCallsign,
  resolveSessionReference,
  suggestCallsigns,
} from '../../../../daemon/lib/names/index.ts';

/** A pool is usable when every callsign is plain lowercase letters, and the list is sorted and free of repeats. */
function isValidCallsignPool(pool: readonly string[]): boolean {
  if (pool.length === 0) return false;
  const seen = new Set<string>();
  let previous: string | undefined;
  for (const callsign of pool) {
    if (!/^[a-z]{2,32}$/.test(callsign)) return false;
    if (seen.has(callsign)) return false;
    if (previous !== undefined && callsign.localeCompare(previous) < 0) return false;
    seen.add(callsign);
    previous = callsign;
  }
  return true;
}

describe('callsign policy', () => {
  it.each([
    { input: 'Hayden', expected: 'hayden' },
    { input: '  Agent-7  ', expected: 'agent-7' },
    { input: 'a', expected: 'a' },
  ])('should normalize valid callsign "$input"', ({ input, expected }) => {
    // Act
    const actual = normalizeCallsign(input);

    // Assert
    should(actual).equal(expected);
  });

  it('should reject invalid callsigns without rewriting them', () => {
    // Arrange
    const input = ['', '   ', '7up', '-lead', 'has space', '[Hayden]', 'a'.repeat(33)];

    // Act
    const actual = input.map(normalizeCallsign);

    // Assert
    should(actual).deepEqual(input.map(() => null));
  });

  it('should preserve readable titles while flattening controls and enforcing the cap', () => {
    // Arrange
    const input = `  [Hayden]\n\tFix   ${'x'.repeat(200)}  `;

    // Act
    const actual = formatSessionTitle(input);

    // Assert
    should(actual).startWith('[Hayden] Fix ');
    should(actual).have.length(120);
  });

  it('should expose only unexpired claims as active', () => {
    // Arrange
    const input = [
      { callsign: 'Ada', ownerId: 'one', claimedAtMs: 10, expiresAtMs: 100 },
      { callsign: 'bert', ownerId: 'two', claimedAtMs: 20, expiresAtMs: 50 },
    ];

    // Act
    const actual = activeCallsigns(input, 50);

    // Assert
    should([...actual]).deepEqual(['ada']);
  });

  it('should rotate deterministically, skip active names, and deduplicate candidates', () => {
    // Arrange
    const pool = ['ada', 'bert', 'ada', 'cleo'];
    const claims = [{ callsign: 'bert', ownerId: 'one', claimedAtMs: 0, expiresAtMs: 100 }];

    // Act
    const actual = availableCallsigns(pool, claims, 50, -1);

    // Assert
    should(actual).deepEqual(['cleo', 'ada']);
  });

  it('should return no candidates for an empty pool', () => {
    // Act
    const actual = availableCallsigns([], [], 0, 0);

    // Assert
    should(actual).deepEqual([]);
  });

  it.each([
    { requested: 0, expected: ['ada'] },
    { requested: 2, expected: ['ada', 'bert'] },
    { requested: 100, expected: ['ada', 'bert', 'cleo'] },
  ])('should bound suggestions for requested count $requested', ({ requested, expected }) => {
    // Act
    const actual = suggestCallsigns(['ada', 'bert', 'cleo'], [], 0, requested, 0);

    // Assert
    should(actual).deepEqual(expected);
  });

  it('should resolve an exact id, then the live holder of a name, and address nothing it cannot pin', () => {
    // Arrange
    const sessions = [
      { id: 'exact', name: 'other', status: 'running' },
      { id: 'older', name: 'ada', status: 'stopped' },
      { id: 'newer', name: 'Ada', status: 'running' },
      { id: 'cleo-1', name: 'cleo', status: 'stopped' },
      { id: 'cleo-2', name: 'cleo', status: 'completed' },
    ];

    // Act
    const exact = resolveSessionReference('exact', sessions);
    const live = resolveSessionReference(' ADA ', sessions);
    const ambiguous = resolveSessionReference('cleo', sessions);
    const unknown = resolveSessionReference('zelda', sessions);

    // Assert — an ambiguous name addresses none, so a peer lookup never pins a wait on a guess.
    should(exact).equal('exact');
    should(live).equal('newer');
    should(ambiguous).be.undefined();
    should(unknown).be.undefined();
  });

  it('should publish a frozen, sorted, unique pool without placeholder callsigns', () => {
    // Act
    const valid = isValidCallsignPool(DEFAULT_CALLSIGN_POOL);

    // Assert
    should(valid).be.true();
    // The names are data in callsigns.txt, compiled into the daemon: the loaded list is whole and starts and ends as it did.
    should(DEFAULT_CALLSIGN_POOL.length).equal(9_992);
    should(DEFAULT_CALLSIGN_POOL[0]).equal('aaden');
    should(DEFAULT_CALLSIGN_POOL).containEql('aaron');
    should(Object.isFrozen(DEFAULT_CALLSIGN_POOL)).be.true();
    for (const excluded of ['baby', 'babyboy', 'babygirl', 'daemon', 'female', 'male', 'unknown']) {
      should(DEFAULT_CALLSIGN_POOL).not.containEql(excluded);
    }
  });

  it.each([
    { input: [] as readonly string[], expected: false },
    { input: ['Ada'], expected: false },
    { input: ['bert', 'ada'], expected: false },
    { input: ['ada', 'ada'], expected: false },
    { input: ['ada', 'bert'], expected: true },
  ])('should validate a candidate pool structurally', ({ input, expected }) => {
    // Act
    const actual = isValidCallsignPool(input);

    // Assert
    should(actual).equal(expected);
  });
});
