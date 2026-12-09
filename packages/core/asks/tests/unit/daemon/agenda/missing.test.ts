import { describe, expect, it } from 'bun:test';
import { AgendaService } from '../../../../daemon/lib/agenda/service.ts';
import { MACHINE_AGENDA_ID } from '../../../../daemon/lib/protocol/agenda.ts';

const serviceOver = (missing?: (id: string) => Promise<boolean>) =>
  new AgendaService(
    {} as never,
    { now: () => '2026-12-09T00:00:00.000Z' as never },
    { has: async () => true, ...(missing === undefined ? {} : { missing }) },
    { raised: async () => undefined },
  );

describe('a missing board owner is confirmed by the registry, never guessed', () => {
  it('is never the machine agenda, never a malformed id, and only what the registry says otherwise', async () => {
    const seen: string[] = [];
    const service = serviceOver(async id => {
      seen.push(id);
      return id === 'mvzyotb7-7613fdae';
    });
    expect(await service.missing(MACHINE_AGENDA_ID)).toBe(false);
    expect(await service.missing('not a session')).toBe(false);
    expect(await service.missing('mvzyotb7-7613fdae')).toBe(true);
    expect(await service.missing('mvzyotb8-7613fdae')).toBe(false);
    expect(seen).toEqual(['mvzyotb7-7613fdae', 'mvzyotb8-7613fdae']);
  });
  it('is false when the registry cannot say', async () => {
    expect(await serviceOver().missing('mvzyotb7-7613fdae')).toBe(false);
  });
});
