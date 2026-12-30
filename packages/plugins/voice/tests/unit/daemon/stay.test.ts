import { describe, expect, test } from 'bun:test';
import { AFTER_CALL_UNLOAD, IDLE_UNLOAD, Stay } from '../../../daemon/lib/engine/stay.ts';

/** Hearing and one engine only a call uses, as the rule tells them. */
const rig = () => {
  const stay = new Stay();
  const told = { hearing: [] as number[], voice: [] as number[] };
  stay.add({ rest: after => void told.hearing.push(after) }, { hears: true });
  stay.add({ rest: after => void told.voice.push(after) });
  return { stay, told };
};
const SOON: number = AFTER_CALL_UNLOAD;
const LATE: number = IDLE_UNLOAD;

describe('room for hearing', () => {
  test('everything that is only kept leaves, and it is said whether anything did', async () => {
    const stay = new Stay();
    expect(await stay.giveWay()).toBe(false);
    // Hearing itself never makes room, and one that is in use says no.
    stay.add({ rest: () => undefined }, { hears: true });
    stay.add({ rest: () => undefined, giveWay: async () => false });
    expect(await stay.giveWay()).toBe(false);
    const gone: string[] = [];
    for (const name of ['voice', 'lock']) stay.add({ rest: () => undefined, giveWay: async () => gone.push(name) > 0 });
    expect([await stay.giveWay(), gone]).toEqual([true, ['voice', 'lock']]);
  });
});

describe('how long an engine stays in memory', () => {
  test('ten minutes after a dictation or a test in Settings, one after a call', () => {
    expect([SOON, LATE]).toEqual([60_000, 600_000]);
    for (const purpose of ['dictate', 'test'] as const) {
      const { stay, told } = rig();
      stay.open(purpose)();
      expect([stay.idle(), told]).toEqual([IDLE_UNLOAD, { hearing: [], voice: [] }]);
    }
    const { stay, told } = rig();
    expect(stay.idle()).toBe(IDLE_UNLOAD);
    const left = stay.open('chat');
    expect(stay.idle()).toBe(IDLE_UNLOAD);
    left();
    left();
    expect([stay.idle(), told]).toEqual([AFTER_CALL_UNLOAD, { hearing: [LATE, SOON], voice: [LATE, SOON] }]);
  });

  test('the minute begins with the end of the LAST call, on whatever device', () => {
    const { stay, told } = rig();
    const [phone, laptop] = [stay.open('chat'), stay.open('chat')];
    phone();
    expect([stay.idle(), told.hearing]).toEqual([IDLE_UNLOAD, [LATE]]);
    laptop();
    expect([stay.idle(), told.hearing]).toEqual([AFTER_CALL_UNLOAD, [LATE, SOON]]);
  });

  test('a second call inside the minute keeps all of them', () => {
    const { stay, told } = rig();
    stay.open('chat')();
    stay.open('chat');
    expect([stay.idle(), told]).toEqual([IDLE_UNLOAD, { hearing: [LATE, SOON, LATE], voice: [LATE, SOON, LATE] }]);
  });

  test('a dictation inside the minute, or beside a call that ends, keeps hearing and nothing else', () => {
    const { stay, told } = rig();
    stay.open('chat')();
    const after = stay.open('dictate');
    expect(stay.idle()).toBe(IDLE_UNLOAD);
    after();
    expect([stay.idle(), told.voice]).toEqual([IDLE_UNLOAD, [LATE, SOON]]);
    const beside = rig();
    const call = beside.stay.open('chat');
    const dictation = beside.stay.open('dictate');
    call();
    expect([beside.stay.idle(), beside.told]).toEqual([IDLE_UNLOAD, { hearing: [LATE], voice: [LATE, SOON] }]);
    dictation();
    expect(beside.stay.idle()).toBe(IDLE_UNLOAD);
  });

  test('a call that only began to open leaves like one that was: what it loaded goes a minute later', () => {
    const { stay } = rig();
    stay.opening();
    expect(stay.idle()).toBe(AFTER_CALL_UNLOAD);
    const beside = rig();
    beside.stay.open('dictate');
    beside.stay.opening();
    expect(beside.stay.idle()).toBe(IDLE_UNLOAD);
  });
});
