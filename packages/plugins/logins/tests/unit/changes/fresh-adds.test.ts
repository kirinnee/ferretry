/** Whose fresh add a removal may take back without a question (`fresh-adds.ts`). Every name is made up. */
import { describe, expect, it } from 'bun:test';
import { FreshAdds, TAKE_BACK_MS } from '../../../daemon/lib/changes/fresh-adds.ts';

const ME = 'mine';
function adds() {
  const clock = { now: 1_000_000 };
  const fresh = new FreshAdds(() => clock.now);
  fresh.added('amber', ME, 'e1');
  return { clock, fresh };
}

describe('taking back one’s own fresh add', () => {
  it('is the same device, the same login and the version that add wrote', () => {
    const { fresh } = adds();
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(true);
    expect(fresh.takesBack('amber', 'other', 'e1')).toBe(false);
    expect(fresh.takesBack('amber', undefined, 'e1')).toBe(false);
    expect(fresh.takesBack('amber', ME, 'e2')).toBe(false);
    expect(fresh.takesBack('birch', ME, 'e1')).toBe(false);
  });

  it('is over after an hour, and a clock that went back proves nothing', () => {
    const { clock, fresh } = adds();
    clock.now += TAKE_BACK_MS;
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(true);
    clock.now += 1;
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(false);
    clock.now = 1;
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(false);
  });

  it('ends with any write to the file, also when a later one puts the same text back', () => {
    const { fresh } = adds();
    fresh.moved('amber', 'e1', false);
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(true);
    fresh.moved('amber', 'e2', false);
    fresh.moved('amber', 'e1', false);
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(false);
  });

  it('is used up by one try, and does not count as a login that was taken away', async () => {
    const { fresh } = adds();
    await fresh.takingBack('amber', async () => fresh.moved('amber', 'absent', true));
    expect([fresh.takesBack('amber', ME, 'e1'), fresh.goneJustNow('amber')]).toEqual([false, false]);
  });

  it('is used up as well when the removal did not go through and the file is still there', async () => {
    const { fresh } = adds();
    await fresh.takingBack('amber', async () => 'refused');
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(false);
  });

  it('knows for an hour which logins were taken away', () => {
    const { clock, fresh } = adds();
    fresh.moved('amber', 'absent', true);
    clock.now += TAKE_BACK_MS;
    expect(fresh.goneJustNow('amber')).toBe(true);
    clock.now += 1;
    expect(fresh.goneJustNow('amber')).toBe(false);
  });

  it('remembers the newest 64 adds', () => {
    const { fresh } = adds();
    for (let n = 0; n < 64; n += 1) fresh.added(`more-${String(n)}`, ME, 'e');
    expect(fresh.takesBack('amber', ME, 'e1')).toBe(false);
    expect(fresh.takesBack('more-0', ME, 'e')).toBe(true);
  });
});
