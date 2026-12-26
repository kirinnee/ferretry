import { describe, expect, it } from 'bun:test';
import { toldRuntimes } from '../../../daemon/lib/service/told-runtimes.ts';

type Row = { name: string; canStart: boolean; why?: string };

const watched = (rows: () => readonly Row[]) => {
  const told: (readonly string[])[] = [];
  const warned: string[] = [];
  let reads = 0;
  const telling = toldRuntimes({
    read: async () => {
      reads += 1;
      return rows();
    },
    tell: names => told.push(names),
    warn: message => warned.push(message),
  });
  return { telling, told, warned, reads: () => reads };
};

describe('telling the views what moved after a publish', () => {
  it('takes the first reading as the baseline and tells nothing', async () => {
    const { telling, told } = watched(() => [{ name: 'a', canStart: true }]);
    await telling.after();
    expect(told).toEqual([]);
  });

  it('names a runtime that appeared, one that went, and one whose start moved (or whose reason did), sorted', async () => {
    let rows: Row[] = [
      { name: 'stays', canStart: true },
      { name: 'goes', canStart: true },
      { name: 'flips', canStart: true },
      { name: 'why', canStart: false, why: 'Sign in first' },
    ];
    const { telling, told } = watched(() => rows);
    await telling.after();
    rows = [
      { name: 'stays', canStart: true },
      { name: 'flips', canStart: false, why: 'Sign in first' },
      { name: 'why', canStart: false, why: 'Tool not installed' },
      { name: 'new', canStart: true },
    ];
    await telling.after();
    expect(told).toEqual([['flips', 'goes', 'new', 'why']]);
  });

  it('says nothing when nothing moved, however often it is asked', async () => {
    const { telling, told } = watched(() => [{ name: 'a', canStart: true }]);
    await telling.after();
    await telling.after();
    await telling.after();
    expect(told).toEqual([]);
  });

  it('runs one reading at a time and gives a call that arrives meanwhile exactly one more', async () => {
    const gates: (() => void)[] = [];
    let runs = 0;
    const telling = toldRuntimes({
      read: async () => {
        runs += 1;
        await new Promise<void>(resolve => gates.push(resolve));
        return [];
      },
      tell: () => undefined,
      warn: () => undefined,
    });
    const first = telling.after();
    const second = telling.after();
    const third = telling.after();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(runs).toBe(1);
    gates[0]?.();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(runs).toBe(2);
    gates[1]?.();
    await Promise.all([first, second, third]);
    expect(runs).toBe(2);
  });

  it('says which runtimes the views were last left at as not startable, so a timer does not tell again what a reading told', async () => {
    let rows: Row[] = [
      { name: 'off', canStart: false, why: 'switched off' },
      { name: 'on', canStart: true },
    ];
    const { telling, told } = watched(() => rows);
    expect(telling.unheard(['off'])).toEqual(['off']);
    await telling.after();
    expect(telling.unheard(['off', 'on'])).toEqual(['off']);
    rows = [
      { name: 'off', canStart: true },
      { name: 'on', canStart: true },
    ];
    await telling.after();
    expect(told).toEqual([['off']]);
    expect(telling.unheard(['off'])).toEqual([]);
  });

  it('says a failed reading once and never throws, then reads again at the next publish', async () => {
    let failing = true;
    const { telling, told, warned } = watched(() => {
      if (failing) throw new Error('the logins cannot be read');
      return [{ name: 'a', canStart: true }];
    });
    await telling.after();
    expect(warned).toHaveLength(1);
    failing = false;
    await telling.after();
    expect(told).toEqual([]);
  });

  it('tells the next true change of a runtime named before the first reading (the name is not kept)', async () => {
    let rows: Row[] = [{ name: 'a', canStart: true }];
    const { telling, told } = watched(() => rows);
    await telling.after(['a']);
    rows = [{ name: 'a', canStart: false, why: 'Sign in first' }];
    await telling.after();
    expect(told).toEqual([['a']]);
  });

  it('tells the next true change of a runtime named before a reading that fails', async () => {
    let failing = false;
    let rows: Row[] = [{ name: 'a', canStart: true }];
    const { telling, told } = watched(() => {
      if (failing) throw new Error('the logins cannot be read');
      return rows;
    });
    await telling.after();
    failing = true;
    await telling.after(['a']);
    failing = false;
    rows = [{ name: 'a', canStart: false, why: 'Sign in first' }];
    await telling.after();
    expect(told).toEqual([['a']]);
  });

  it('answers every name as unheard after a failed reading, until a reading succeeds', async () => {
    let failing = false;
    const { telling } = watched(() => {
      if (failing) throw new Error('the logins cannot be read');
      return [{ name: 'on', canStart: true }];
    });
    await telling.after();
    expect(telling.unheard(['on'])).toEqual([]);
    failing = true;
    await telling.after();
    expect(telling.unheard(['on'])).toEqual(['on']);
    failing = false;
    await telling.after();
    expect(telling.unheard(['on'])).toEqual([]);
  });
});
