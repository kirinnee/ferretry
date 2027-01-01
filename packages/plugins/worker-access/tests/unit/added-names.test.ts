import { describe, expect, test } from 'bun:test';
import { AddedNames } from '../../daemon/adapters/added-names.ts';
import { LAB, OFFICE, settle } from '../support/world.ts';

/** The names over a list of devices a test can change; `reads` counts how often it was asked for. */
const over = (devices: { id: string; name: string }[]) => {
  const seen = { reads: 0, learned: 0, warned: [] as string[], fails: false };
  const names = new AddedNames(
    {
      devices: async () => {
        seen.reads += 1;
        if (seen.fails) throw new Error('the disk is gone');
        return devices as never;
      },
    },
    {
      learned: () => {
        seen.learned += 1;
      },
      warn: line => void seen.warned.push(line),
    },
  );
  return { names, seen, devices };
};

describe('the names computers were added under', () => {
  test('are answered at once, and a name that is known is not read again', async () => {
    const { names, seen } = over([{ id: OFFICE, name: 'office-box' }]);
    await names.read();
    expect([names.of(OFFICE), names.of(OFFICE)]).toEqual(['office-box', 'office-box']);
    expect(seen).toMatchObject({ reads: 1, learned: 0 });
  });

  test('one that is not known is looked for once more, and its coming is told', async () => {
    const { names, seen, devices } = over([]);
    await names.read();
    devices.push({ id: LAB, name: 'lab-box' });
    expect([names.of(LAB), names.of(LAB)]).toEqual([undefined, undefined]);
    await settle();
    expect(names.of(LAB)).toBe('lab-box');
    expect(seen.reads).toBe(2);
    expect(seen.learned).toBeGreaterThan(0);
  });

  test('one that was never added stays unknown and wakes nobody', async () => {
    const { names, seen } = over([]);
    expect(names.of(LAB)).toBeUndefined();
    await settle();
    expect([names.of(LAB), seen.learned]).toEqual([undefined, 0]);
  });

  test('a read that fails leaves what was known, and is said', async () => {
    const { names, seen } = over([{ id: OFFICE, name: 'office-box' }]);
    await names.read();
    seen.fails = true;
    await names.read();
    expect(names.of(OFFICE)).toBe('office-box');
    expect(seen.warned).toHaveLength(1);
  });
});
