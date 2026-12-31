import { describe, expect, test } from 'bun:test';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, type BusyCause, busyCauseOf, waitsForRoomWords } from '../../../contract/index.ts';
import { machineStartRefusal } from '../../../daemon/lib/ferrets/machine-start-hold.ts';

const refusal = (reason: MachineHold['reason'], disk?: MachineHold['disk']): string =>
  machineStartRefusal(AGENT_ORIGIN, false, () => ({
    ...{ reason, holdStarts: true, shedOptional: true },
    ...(disk === undefined ? {} : { disk }),
  }))?.reason ?? '';

describe('a start the computer has no room for', () => {
  test('every refusal the machine really makes is read back as its cause', () => {
    const real: readonly (readonly [MachineHold['reason'], BusyCause])[] = [
      ['disk', 'disk'],
      ['memory', 'memory'],
      ['daemon-memory', 'daemon-memory'],
      ['load', 'load'],
      ['delay', 'load'],
    ];
    for (const [reason, cause] of real) expect(busyCauseOf(refusal(reason))).toBe(cause);
    // With the numbers of the disk in it, as a real one has them.
    const disk = { freeBytes: 19 * 1024 ** 3, wantBytes: 24 * 1024 ** 3 };
    expect(refusal('disk', disk)).toContain('19 GB free');
    expect(busyCauseOf(refusal('disk', disk))).toBe('disk');
  });

  test('any other refusal is not a busy computer', () => {
    for (const other of ['', 'no such runtime: claude-x', 'The provider is overloaded; try again later.'])
      expect(busyCauseOf(other)).toBeUndefined();
  });

  test('the words name the cause, and a full disk has the way out', () => {
    expect(waitsForRoomWords('load')).toBe('this computer is too busy. It starts by itself, and you are told.');
    expect(waitsForRoomWords('memory')).toContain('short of memory');
    expect(waitsForRoomWords('daemon-memory')).toContain('Ferretry is using a lot of memory');
    expect(waitsForRoomWords('disk')).toContain('free some space');
  });
});
