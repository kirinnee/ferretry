import { describe, expect, test } from 'bun:test';
import {
  type AgendaDefaultPorts,
  type AgendaModeFacts,
  AgendaModeError,
  AgendaModeService,
  adoptAgendaDefault,
  agendaModeNote,
  modeLine,
} from '../../../daemon/lib/agenda-mode.ts';

function service(facts: AgendaModeFacts | undefined, kept = true) {
  let now = facts;
  const told: string[] = [];
  const writes: Array<readonly [string, boolean, string]> = [];
  const modes = new AgendaModeService({
    facts: async () => now,
    write: async (ferret, enabled, at) => {
      writes.push([ferret, enabled, at]);
      if (now !== undefined) now = { ...now, enabled };
    },
    now: () => '2026-10-29T10:00:00.000Z',
    tell: async (_ferret, line) => {
      told.push(line);
      return kept;
    },
  });
  return { modes, writes, told };
}

function defaults(options: { readonly machine: boolean; readonly recorded?: boolean }) {
  const enabled: string[] = [];
  const reads: string[] = [];
  const ports: AgendaDefaultPorts = {
    machineDefault: () => {
      reads.push('machine');
      return options.machine;
    },
    recorded: async () => options.recorded,
    enable: async ferret => {
      enabled.push(ferret);
    },
  };
  return { ports, enabled, reads };
}

describe('AgendaModeService', () => {
  test('reads the switch without a restart', async () => {
    const { modes } = service({ enabled: true, running: true });
    expect(await modes.get('f1')).toEqual({ enabled: true, restartRequired: false, note: 'Agenda mode is on.' });
  });

  test('leaves one line for the next message and needs no restart; a stopped one too, so no older line is told as the newest', async () => {
    const running = service({ enabled: true, running: true });
    const stopped = service({ enabled: true, running: false });
    expect(await running.modes.set('f1', false)).toEqual({
      restartRequired: false,
      note: 'Agenda mode is off, from your next message on.',
    });
    expect((await stopped.modes.set('f1', false)).restartRequired).toBe(false);
    expect([running.told, stopped.told]).toEqual([[modeLine(false)], [modeLine(false)]]);
    const unsaid = service({ enabled: true, running: false }, false);
    expect((await unsaid.modes.set('f1', false)).restartRequired, 'it starts anyway').toBe(false);
    expect(running.writes).toEqual([['f1', false, '2026-10-29T10:00:00.000Z']]);
  });

  test('pressed off and on at once, no line says the other thing than the switch', async () => {
    let enabled = true;
    const told: string[] = [];
    const modes: AgendaModeService = new AgendaModeService({
      facts: async () => ({ enabled, running: true }),
      write: async (ferret, wanted) => {
        enabled = wanted;
        // The second press lands between the first one's switch and its line.
        if (!wanted) await modes.set(ferret, true);
      },
      now: () => '2026-10-29T10:00:00.000Z',
      tell: async (_ferret, line) => {
        told.push(line);
        return true;
      },
    });
    await modes.set('f1', false);
    expect(enabled).toBe(true);
    expect(told).toEqual([modeLine(true), modeLine(true)]);
  });

  test('says so when the line could not be left: the switch stands and the ferret reads it at a restart', async () => {
    const { modes, writes } = service({ enabled: false, running: true }, false);
    expect(await modes.set('f1', true)).toEqual({
      restartRequired: true,
      note: 'Agenda mode is on. The ferret could not be told: it reads that when it restarts.',
    });
    expect(writes).toHaveLength(1);
  });

  test('the line for off says where the words go, and what goes on', () => {
    for (const part of [
      'answer in this chat',
      'give the thing itself here',
      'Options, Agenda',
      'open items stay',
      'Passwords, codes and approvals',
    ])
      expect(modeLine(false)).toContain(part);
    expect(modeLine(true)).toContain('now ON');
    expect(`${modeLine(true)}${modeLine(false)}`).not.toContain('\n');
  });

  test('says a switch already in place was already so, and needs no restart', async () => {
    const { modes, told } = service({ enabled: true, running: true });
    const outcome = await modes.set('f1', true);
    expect(told).toEqual([]);
    expect(outcome.restartRequired).toBe(false);
    expect(outcome.note).toBe('Agenda mode was already on.');
  });

  test('refuses a ferret that does not exist, and writes nothing', async () => {
    const { modes, writes } = service(undefined);
    await expect(modes.set('ghost', true)).rejects.toBeInstanceOf(AgendaModeError);
    await expect(modes.get('ghost')).rejects.toBeInstanceOf(AgendaModeError);
    expect(writes).toEqual([]);
  });

  test('words the note by what is on, whether it changed and whether the ferret runs', () => {
    expect(agendaModeNote(false, true, false)).toMatch(/when it starts/u);
    expect(agendaModeNote(false, true, true)).toMatch(/from your next message on/u);
    expect(agendaModeNote(true, false, true)).toBe('Agenda mode was already on.');
  });
});

describe('adoptAgendaDefault', () => {
  test('turns agenda mode on for a new ordinary ferret when the machine default is on', async () => {
    const { ports, enabled } = defaults({ machine: true });
    expect(await adoptAgendaDefault(ports, 'f1', true)).toBe(true);
    expect(enabled).toEqual(['f1']);
  });

  test('leaves a ferret alone when the machine default is off', async () => {
    const { ports, enabled } = defaults({ machine: false });
    expect(await adoptAgendaDefault(ports, 'f1', true)).toBe(false);
    expect(enabled).toEqual([]);
  });

  test('never overrules a switch the ferret already recorded, on or off', async () => {
    const off = defaults({ machine: true, recorded: false });
    const on = defaults({ machine: true, recorded: true });
    expect(await adoptAgendaDefault(off.ports, 'f1', true)).toBe(false);
    expect(await adoptAgendaDefault(on.ports, 'f2', true)).toBe(false);
    expect(off.enabled).toEqual([]);
    expect(on.enabled).toEqual([]);
  });

  test('skips a ferret the daemon runs for itself without reading the machine', async () => {
    const { ports, enabled, reads } = defaults({ machine: true });
    expect(await adoptAgendaDefault(ports, 'f1', false)).toBe(false);
    expect(enabled).toEqual([]);
    expect(reads).toEqual([]);
  });
});
