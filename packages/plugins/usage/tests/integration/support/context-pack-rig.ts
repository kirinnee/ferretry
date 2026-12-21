/**
 * A pack of 60 invented ferrets (100 turns each, shared files read twice) behind a fake Conversation, over the real Usage
 * route, analyzer and fold. Shared by the deterministic test (tests/integration) and the timing test (tests/realworld).
 */
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import type { ContextEventPage, ContextEventsOptions } from '@ferretry/plugin-conversation/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeLogins, sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { ok } from '@ferretry/std';
import usage from '../../../daemon/index.ts';
import { call, message, result, turn, usage as usageEvent } from '../../support/context-fixtures.ts';

export const MEMBERS = 60;
export const TURNS = 100;

const page = (member: number): ContextEventPage => {
  const events = Array.from({ length: TURNS }, (_, n) => {
    const t = n * 10;
    const file = `/work/app/m${String(member % 7)}/f${String(n % 9)}.ts`;
    return [
      turn(t, 'started'),
      message(t + 1, 'user', 400),
      call(t + 2, `a${String(n)}`, 'Read', file, 80, file),
      result(t + 3, `a${String(n)}`, 6_000),
      call(t + 4, `b${String(n)}`, 'Read', file, 80, file),
      result(t + 5, `b${String(n)}`, 6_000),
      call(t + 6, `c${String(n)}`, 'Bash', undefined, 80, `k${String(n)}`),
      result(t + 7, `c${String(n)}`, 900),
      usageEvent(t + 8, { contextTokens: 9_100 + n * 700 }),
      turn(t + 9, 'completed'),
    ];
  }).flat();
  return {
    v: 1,
    spendFromOffset: 0,
    file: `file-${String(member)}`,
    checkpoint: `p-${String(member)}`,
    from: 0,
    end: 900_000,
    size: 900_000,
    events,
  };
};

export async function bootPack() {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), state: 'working', login: 'work' });
  for (let n = 1; n < MEMBERS; n++)
    ferrets.add({ id: ferretId(`m${String(n)}`), state: 'working', login: 'work', parent: ferretId('lead') });
  const conversation = {
    ...fakeConversation(),
    events: async (ferret: string, options?: ContextEventsOptions) => {
      // A real read waits on the disk: the loop is free to answer others for that moment.
      await new Promise(resolve => setTimeout(resolve, 0));
      const member = ferret === 'lead' ? 0 : Number(ferret.slice(1));
      return ok(
        options?.from === undefined || options.from === 0
          ? page(member)
          : { ...page(member), from: options.from, events: [] },
      );
    },
  };
  return await testHost({
    plugins: [usage],
    clock: fixedClock('2026-12-20T09:30:00.000Z'),
    fakes: { ferrets, conversation, logins: fakeLogins([sampleLogin('work')]), vault: new FakeVault() },
  });
}
