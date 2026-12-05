import { describe, it } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import should from 'should';
import { HoldsFile, InputRequestFiles } from '../../../../contract/index.ts';
import { InputStateJournal } from '../../../../daemon/adapters/inputs/journal.ts';
import type { InputCaller } from '../../../../daemon/lib/inputs/ports.ts';
import type { AgendaId } from '../../../../daemon/lib/inputs/wire.ts';
import { SESSION, inputRequestService } from './support.ts';

/**
 * A RESTART READS THE REQUEST FILES AND THE HOLD LOG ONCE, not once per ferret (PE pattern F1). Request files are never
 * deleted, so a per-ferret read was ferrets × files: 2,000 requests over 1,000 ferrets was 245 s and 2.0 M fs calls.
 */
const OWNER: InputCaller = { kind: 'owner', actor: { kind: 'host' }, carrier: 'loopback' };
const NOW = '2026-10-30T12:00:00.000Z';
const FERRETS = 60;
const REQUESTS = 180;
const id = (n: number): string => n.toString(16).padStart(32, '0');
const raise = {
  target: { kind: 'terminal', key: 'dev' },
  prompt: 'Password:',
  sensitivity: 'secret',
  submit: 'offer-owner',
};
const record = (n: number, ferret: string, state: string, expiresAt: string) =>
  JSON.stringify({ format: 1, id: id(n), ferret, raise, state, raisedAt: '2026-10-29T12:00:00.000Z', expiresAt });
const hold = (ferret: string, n: number, event: 'began' | 'ended') =>
  `${JSON.stringify({
    format: 1,
    ferret,
    hold: `${id(n)}/1`,
    names: ['dev'],
    at: NOW,
    target: { kind: 'terminal', key: 'dev' },
    event,
    until: '2026-10-30T12:05:00.000Z',
  })}\n`;

function world() {
  const folder = new MemoryStateFolder();
  const real = folder.port([HoldsFile, InputRequestFiles]);
  const calls = { requests: 0, holds: 0, cards: 0 };
  const port: StatePort = {
    ...real,
    list: (async (...args: unknown[]) => {
      calls.requests += 1;
      return await (real.list as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as StatePort['list'],
    read: (async (...args: unknown[]) => {
      calls.requests += 1;
      return await (real.read as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as StatePort['read'],
    lines: ((...args: unknown[]) => {
      calls.holds += 1;
      return (real.lines as (...a: unknown[]) => unknown)(...args);
    }) as StatePort['lines'],
  };
  const journal = new InputStateJournal(
    port,
    async () => {
      calls.cards += 1;
      return 'A1' as AgendaId;
    },
    () => NOW,
  );
  // REQUESTS - 1 old finished records spread over FERRETS ferrets, each ferret with an ended hold, and one live request.
  let log = '';
  for (let n = 1; n < REQUESTS; n += 1) {
    const ferret = `f-${n % FERRETS}`;
    folder.plant(InputRequestFiles, record(n, ferret, 'delivered', '2026-10-28T12:00:00.000Z'), id(n));
    if (n <= FERRETS) log += hold(ferret, n, 'began') + hold(ferret, n, 'ended');
  }
  folder.plant(InputRequestFiles, record(REQUESTS, SESSION, 'pending', '2026-10-30T12:30:00.000Z'), id(REQUESTS));
  folder.plant(HoldsFile, log);
  return { calls, service: () => inputRequestService({ journal }).service };
}

describe('restoring input requests after a restart', () => {
  it('should read every request file and the hold log once, however many ferrets there are', async () => {
    const { calls, service } = world();
    await service().restore();
    // One listing and one read per file; a per-ferret read would be FERRETS × REQUESTS.
    should(calls.requests).be.belowOrEqual(2 * REQUESTS);
    // The hold log: one read to find the sessions, one for the holds. Never one per ferret.
    should(calls.holds).be.belowOrEqual(2);
  });

  it('should look up a card only for a request that can still come back, and bring that one back', async () => {
    const { calls, service } = world();
    const restored = service();
    await restored.restore();
    // The finished ones ended over an hour ago: revive would drop them, so their cards are not asked about.
    should(calls.cards).equal(1);
    should((await restored.list(OWNER)).map(request => request.id)).eql([id(REQUESTS)]);
  });
});
