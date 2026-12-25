import { afterAll, describe, expect, test } from 'bun:test';
import type { AgendaFerretsContext } from '@ferretry/core-asks/contract';
import { err, ok } from '@ferretry/std';
import { asksHalf } from '../../../../asks/tests/support/daemon/asks-half.ts';
import { InputAgentNotifierAdapter, InputAsksAdapter, leadTellSendId } from '../../../daemon/adapters/inputs/asks.ts';
import { byItselfOf } from '../../../daemon/inputs.ts';
import { InputRequestError } from '../../../daemon/lib/inputs/errors.ts';
import { SurfaceControl } from '../../../../../plugins/terminals/daemon/lib/agent-tools/control.ts';
import {
  type TerminalToolPorts,
  TerminalToolService,
} from '../../../../../plugins/terminals/daemon/lib/agent-tools/service.ts';
import { SESSION } from '../../unit/daemon/inputs/grant-fixtures.ts';
import { SUDO_RAISE, world } from '../../unit/daemon/inputs/world.ts';

/**
 * ONE WISH, ALL REAL PARTS: a ferret that works by itself is at a password prompt in its terminal, and nobody typed the owner into this.
 *
 *   Asks' rule (the real half, over a lineage Ferrets would give) -> Terminals' real door (`terminal_ask_owner`, `terminal_request_input`)
 *   -> the Vault's real view of Asks (the one the daemon hands the Vault) -> the Vault's real input service and its real Asks adapter
 *   -> a message in the queue of the nearest LIVE lead.
 *
 * Only the places that hold bytes are not real (tmux, the page, the owner's own screen): the path from rule to queue is. The lineage is
 * made up: `tess` (the helper), her lead `mid` who has STOPPED, and above it `lead`, the owner's own ferret, callsign `lizzette`.
 */
const TESS = SESSION;
const FERRETS: Record<string, { lead?: string; callsign?: string; mode: string; birth: string; live: boolean }> = {
  lead: { callsign: 'lizzette', mode: 'interactive', birth: 'person', live: true },
  mid: { lead: 'lead', callsign: 'mikael', mode: 'auto', birth: 'agent', live: false },
  [TESS]: { lead: 'mid', callsign: 'tess', mode: 'auto', birth: 'agent', live: true },
  solo: { callsign: 'solo', mode: 'auto', birth: 'person', live: true },
  ada: { callsign: 'ada', mode: 'interactive', birth: 'person', live: true },
};
const ferrets: AgendaFerretsContext = {
  has: async id => id in FERRETS,
  leadOf: async id => FERRETS[id]?.lead,
  addressOf: async id => FERRETS[id]?.callsign ?? id,
  get: async id =>
    FERRETS[id] === undefined
      ? undefined
      : ({ id, mode: FERRETS[id].mode, birth: FERRETS[id].birth, live: FERRETS[id].live, updatedAt: '1' } as never),
  all: async () => Object.keys(FERRETS),
};

const halves: Awaited<ReturnType<typeof asksHalf>>[] = [];
afterAll(async () => {
  for (const half of halves) await half.close();
});

/** The whole path, built the way the daemon builds it (the Vault's own view of Asks, its own adapter, its own reading of "by itself"). */
async function chain() {
  const half = await asksHalf({ 'agenda.context:ferrets': ferrets });
  halves.push(half);
  const view = half.asksV2For('vault');
  const toldLead: { ferret: string; message: string; sendId: string }[] = [];
  const queued = (view as { tell?: typeof view.tell }).tell;
  const recorded = {
    ...view,
    tell: async (ferret: string, text: string, sendId: string) => {
      toldLead.push({ ferret, message: text, sendId });
      return (await queued?.(ferret, text, sendId)) ?? 'queued';
    },
  } as typeof view;
  const adapter = new InputAsksAdapter(recorded, {} as never);
  const w = world({
    sessions: [TESS, 'solo', 'ada'],
    byItselfFrom: byItselfOf(recorded),
    reachOwner: async (session, card, id) => await adapter.reachOwner(session, card, id),
    notifier: new InputAgentNotifierAdapter(recorded),
  });
  const opened: string[] = [];
  const rows = [{ id: 't-1', name: 'dev', title: 'dev', openedBy: { by: 'agent' as const, sessionId: TESS } }];
  const ports: TerminalToolPorts = {
    terminals: {
      list: async () => ({ terminals: rows, slots: 0 }) as never,
      create: async (_session: string, input: { name?: string }) => {
        opened.push(input.name ?? '');
        return rows[0] as never;
      },
      write: async () => undefined,
      text: async () => '[sudo] password for kirin: ',
      foreground: async () => 'sudo',
      close: async () => undefined,
    },
    control: new SurfaceControl({ publish: async () => undefined, history: async () => [] }, { now: () => 1_000_000 }),
    act: async (_id, _op, fn) => ok(await fn()),
    read: async fn => fn({ text: (value: string) => value } as never),
    clock: { now: () => 1_000_000 },
    sleep: async () => undefined,
    // The Vault's view, exactly as the Vault hands it to Terminals: the rule and Ferretry's own item.
    ownerReach: async ferret => await recorded.ownerReach?.(ferret),
    passToOwner: async (ferret, question) => void (await recorded.passToOwner?.(ferret, question)),
    raiseInput: async (ferret, raise, askedBy) => {
      try {
        return ok((await w.service.raiseForFerret(ferret, raise, askedBy)) as never);
      } catch (error) {
        if (error instanceof InputRequestError) return err(error.message);
        throw error;
      }
    },
  };
  const door = new TerminalToolService(ports);
  const items = async () => (await half.asksV2For('agenda').find({ state: ['open'], type: ['task'] })).rows;
  return { half, recorded, w, door, toldLead, opened, items, adapter };
}

const tess = { kind: 'agent', sessionId: TESS, name: 'Tess' } as const;
const refusalOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected the door to refuse');
};

describe('rule -> door -> Vault view -> the live lead’s queue (all real parts)', () => {
  test('the rule passes over a lead that has stopped and names the nearest live one, call name for the sentence and id for the queue', async () => {
    const c = await chain();
    const reach = await c.recorded.ownerReach?.(TESS);
    expect(reach).toMatchObject({ allowed: false, lead: 'lizzette', leadId: 'lead' });
    expect(await c.recorded.ownerReach?.('ada')).toEqual({ allowed: true });
  });

  test('terminal_ask_owner by a ferret with a live lead above: refused with the lead’s fy send, nothing opened, nothing raised, nothing queued', async () => {
    const c = await chain();
    const said = await refusalOf(
      c.door.call(tess, { tool: 'terminal.ask_owner', name: 'dev', message: 'take over the sudo prompt' }),
    );
    expect(said).toContain('fy send lizzette');
    expect(said).toContain('What your lead needs to hear');
    expect(c.opened).toEqual([]);
    expect(await c.items()).toEqual([]);
    expect(c.toldLead).toEqual([]);
  });

  test('terminal_request_input by it: ONE item of Ferretry’s own, and the message lands in the queue of `lead` (never the stopped `mid`)', async () => {
    const c = await chain();
    const out = await c.door.call(tess, {
      tool: 'terminal.request_input',
      name: 'dev',
      raise: { prompt: SUDO_RAISE.prompt, sensitivity: 'secret', submit: 'owner-default' },
    });
    expect(out.summary).toContain('Asked the owner for the value');
    // the card is Ferretry's own, worded as Ferretry's, naming the ferret
    expect(c.w.cards).toHaveLength(1);
    const who = await c.recorded.describeFerret?.(TESS);
    // the callsign is shown as a title (`Tess`), so the words are compared without the case
    expect((c.w.cards[0]?.ask ?? '').toLowerCase()).toContain(
      `ferretry asks for ${(who?.name ?? 'a ferret').toLowerCase()}`,
    );
    // and the nearest live lead, by id, is told once; nobody else
    expect(c.toldLead.map(sent => sent.ferret)).toEqual(['lead']);
    expect(c.toldLead[0]?.message).toContain("on the owner's list as Ferretry's own item");
    expect(c.toldLead[0]?.sendId).toBe(leadTellSendId(TESS, c.w.cards[0]?.requestId ?? ''));
    // a password is never in what the lead reads
    expect(JSON.stringify(c.toldLead)).not.toContain('hunter2');
    // the queue itself (the real outbox of the real Asks half) holds exactly that one row, for `lead`
    const outbox = await queuedFor(c.half.databasePath());
    expect(outbox).toEqual(['lead']);
  });

  test('the owner’s own ferret asks as ever: the door lets it through, nothing is passed to a lead', async () => {
    const c = await chain();
    expect(await c.recorded.ownerReach?.('ada')).toEqual({ allowed: true });
    expect(c.toldLead).toEqual([]);
    expect(await c.items()).toEqual([]);
  });
});

/** The ferrets that have a row waiting in the real Asks outbox (what the daemon sends next), read from its own file. */
async function queuedFor(path: string): Promise<string[]> {
  const { Database } = await import('bun:sqlite');
  const db = new Database(path, { readonly: true });
  try {
    return (db.query('SELECT payload FROM outbox').all() as { payload: string }[]).map(
      row => (JSON.parse(row.payload) as { ferret: string }).ferret,
    );
  } finally {
    db.close();
  }
}
