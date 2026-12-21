import { describe, it } from 'bun:test';
import should from 'should';
import { buildLeadReport, causeDetail, leadMessage, type LeadCause } from '../../daemon/lib/lead-report.ts';
import {
  parseLeadToldMemory,
  WardenLeadTeller,
  type LeadRequest,
  type LeadToldMemory,
  type WardenLeadTellerPorts,
} from '../../daemon/lib/lead-teller.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { session } from './sweep-harness.ts';

const NOW = Date.parse('2026-12-21T18:00:00.000Z');
const SWEEP = 5 * 60_000;
const WREN = { id: 'wren-1', name: 'wren' };

const HUNG: LeadCause = {
  kind: 'ci_wait',
  why: { code: 'hung', check: 'integration', pr: 'https://github.com/o/r/pull/7', runMin: 20, usualMin: 10 },
};
const BROKEN: LeadCause = {
  kind: 'ci_wait',
  why: { code: 'base_broken', check: 'unit', repo: 'o/r', base: 'main', prs: 5 },
};

const view = (id: string, parent?: string): WardenSessionView => {
  const base = session({ id, status: 'running' });
  return { ...base, config: { ...base.config, ...(parent === undefined ? {} : { parent }) } };
};

function teller(fleet: readonly WardenSessionView[], nudgeFails = false) {
  const nudges: { lead: string; message: string; sendId?: string }[] = [];
  const notes: unknown[] = [];
  const journal: string[] = [];
  let stored: unknown;
  let now = NOW;
  const ports: WardenLeadTellerPorts = {
    mask: async text => text,
    fleet: async () => fleet,
    nudge: async (lead, message, sendId) => {
      if (nudgeFails) throw new Error('refused');
      nudges.push({ lead, message, ...(sendId === undefined ? {} : { sendId }) });
    },
    noteOwner: async notice => {
      notes.push(notice);
      return 'created';
    },
    memory: {
      read: async () => stored,
      write: async (memory: LeadToldMemory) => {
        stored = memory;
      },
    },
    journal: { record: type => journal.push(type) },
    nowMs: () => now,
  };
  const instance = new WardenLeadTeller(ports);
  return {
    tell: async (request: Partial<LeadRequest> = {}) =>
      await instance.tell({ sessionId: 'child', cause: HUNG, causeKey: 'hung|o/r#7|a|integration', ...request }),
    reconcile: async () => await instance.reconcile(),
    nudges,
    notes,
    journal,
    records: () => Object.values(parseLeadToldMemory(stored)),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('what a lead is told about CI', () => {
  it('should say which check hung, on which pull request, how long it ran and what is usual, and do nothing to it', () => {
    const report = buildLeadReport(WREN, HUNG);
    should(report.happened).equal(
      'The check "integration" on https://github.com/o/r/pull/7 (wren) hung: it has run 20 min, twice its usual 10 min.',
    );
    should(report.why).containEql('stopped and re-ran nothing');
    should(report.options.flatMap(option => option.commands)).eql([]);
    should(leadMessage(report)).containEql('Warden notice about your ferret wren (wren-1)');
  });

  it('should say the base is broken by a check that fails on the pull requests and on the base, and hold nothing back', () => {
    const report = buildLeadReport(WREN, BROKEN);
    should(report.happened).equal(
      'The base is broken by the check "unit": it fails on 5 open pull requests of o/r and on their base main.',
    );
    should(report.why).containEql('holds nothing back');
    should(report.options.map(option => option.label)).have.length(2);
  });

  it('should tell one cause from another by its facts', () => {
    should(causeDetail(HUNG)).eql(HUNG.kind === 'ci_wait' ? HUNG.why : undefined);
  });
});

describe('a CI notice is for the lead only', () => {
  it('should reach the lead once, under a stable send id, and never be probed for a read', async () => {
    const t = teller([view('child', 'boss'), view('boss')]);

    await t.tell();
    await t.reconcile();
    const again = await t.tell();
    await t.reconcile();

    should(again).equal('already');
    should(t.nudges.map(sent => sent.lead)).eql(['boss']);
    should(t.nudges[0]?.sendId).match(/^warden-lead-[0-9a-f]{64}$/u);
    should(t.records()[0]?.payload?.anomalyKind).equal('lead_ci_wait');
    should(t.records()[0]?.payload?.unresolved).equal(false);
    should(t.notes).eql([]);
  });

  it('should never reach the owner when nobody leads the ferret: it stays pending, is tried at a bounded pace, then recorded unheard', async () => {
    const t = teller([view('child')]);

    await t.tell({ cause: BROKEN, causeKey: 'base|o/r|main|unit|top' });
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await t.reconcile();
      t.advance(SWEEP);
    }

    should(t.notes).eql([]);
    should(t.nudges).eql([]);
    should(t.journal.filter(type => type === 'fleet.warden_lead_unheard')).have.length(1);
    should(t.records()[0]).containDeep({ to: 'unsent' });
    should(t.records()[0]?.pending).be.undefined();
  });

  it('should keep it for the lead when the send fails, and never turn to the owner', async () => {
    const failing = teller([view('child', 'boss'), view('boss')], true);

    await failing.tell();
    await failing.reconcile();

    should(failing.notes).eql([]);
    should(failing.records()[0]).containDeep({ pending: true, tries: 1 });
  });
});
