import { describe, expect, it } from 'bun:test';
import type { AgendaFerretsContext } from '../../../contract/index.ts';
import { agendaContext } from '../../../daemon/adapters/agenda-context.ts';
import { ferretLifecycle } from '../../../daemon/adapters/ferret-lifecycle.ts';
import { MACHINE_AGENDA_ID } from '../../../daemon/lib/protocol/agenda.ts';

const ferrets = (over: Partial<AgendaFerretsContext> = {}): AgendaFerretsContext => ({
  has: async () => true,
  leadOf: async () => undefined,
  addressOf: async id => id,
  get: async () => undefined,
  all: async () => [],
  ...over,
});
const bound = (context: AgendaFerretsContext | 'unavailable') =>
  agendaContext(
    key => (key === 'ferrets' ? context : 'unavailable'),
    () => undefined,
  );

describe('who a missing ferret is, and who may touch whom, as Ferrets says it', () => {
  it('calls a ferret missing only when Ferrets is on and does not hold it; the machine agenda is never missing', async () => {
    const on = bound(ferrets({ has: async id => id === 'here' }));
    const off = bound('unavailable');

    expect(await on.sessions.missing?.('gone')).toBe(true);
    expect(await on.sessions.missing?.('here')).toBe(false);
    expect(await on.sessions.missing?.(MACHINE_AGENDA_ID)).toBe(false);
    expect(await off.sessions.missing?.('gone')).toBe(false);
  });

  it('lets a ferret touch itself and whoever its lead chain reaches, and no one else', async () => {
    const leads: Record<string, string | undefined> = { grandchild: 'child', child: 'lead' };
    const { reach } = bound(ferrets({ leadOf: async id => leads[id] }));

    expect(await reach.mayTouch('lead', 'lead')).toBe(true);
    expect(await reach.mayTouch('lead', 'grandchild')).toBe(true);
    expect(await reach.mayTouch('child', 'lead')).toBe(false);
    expect(await reach.mayTouch('stranger', 'grandchild')).toBe(false);
  });

  it('does not read a lead chain longer than Ferrets’ own bound as a lineage, nor any chain while Ferrets is off', async () => {
    const endless = bound(ferrets({ leadOf: async id => `${id}x` }));
    const off = bound('unavailable');

    expect(await endless.reach.mayTouch('lead', 'start')).toBe(false);
    expect(await off.reach.mayTouch('lead', 'lead')).toBe(false);
  });
});

describe('the reply batcher’s view of a ferret’s lifecycle', () => {
  const state = async (
    context: AgendaFerretsContext | 'unavailable',
    id: string,
  ): Promise<'live' | 'stopped' | 'gone' | 'unknown'> => await ferretLifecycle(() => context).state(id);
  const described = (live: boolean) => ({ live }) as unknown as Awaited<ReturnType<AgendaFerretsContext['get']>>;

  it('says stopped, live, gone or unknown only on Ferrets’ own record', async () => {
    expect(await state(ferrets({ get: async () => described(false) }), 'f1')).toBe('stopped');
    expect(await state(ferrets({ get: async () => described(true) }), 'f1')).toBe('live');
    expect(await state(ferrets({ has: async () => false }), 'f1')).toBe('gone');
    expect(await state(ferrets({ has: async () => true }), 'f1')).toBe('unknown');
  });

  it('closes nothing when Ferrets is off, the machine agenda is asked, or a read fails', async () => {
    const failing = ferrets({ get: async () => Promise.reject(new Error('registry offline')) });

    expect(await state('unavailable', 'f1')).toBe('unknown');
    expect(await state(ferrets({ has: async () => false }), MACHINE_AGENDA_ID)).toBe('unknown');
    expect(await state(failing, 'f1')).toBe('unknown');
  });
});
