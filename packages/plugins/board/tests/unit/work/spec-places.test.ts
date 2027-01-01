import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { PlacePlan, PlacePlanLine, PlaceSaid } from '@ferretry/core-asks/contract';
import should from 'should';
import type { TaskId, TriageRecord } from '../../../contract/index.ts';
import {
  ADDED_SECTION,
  ADDED_SECTION_SENTENCE,
  MAX_WORK_SPEC_BYTES,
  requiredSections,
  triageDepth,
} from '../../../contract/index.ts';
import { specWiring } from '../../../daemon/spec-wiring.ts';
import { boardTask } from '../../support/board.ts';
import { doorTo } from '../../support/old-item.ts';
import { workWorld } from '../../support/work.ts';
import { triage } from './fixtures.ts';

/** The sentences as they are really sent, and what the chat makes of each: its own rows read this same file, so another wording here is seen there. */
const LINES = JSON.parse(
  readFileSync(new URL('../../../../conversation/tests/support/told-lines.json', import.meta.url), 'utf8'),
) as Record<string, { readonly message: string }>;
const F1 = 'F1' as TaskId;
const OWNER = { kind: 'owner' } as const;
const STAYS = { text: 'Stays on the shelf Tea' };
const REACHES = { text: 'Reaches into Coffee: needs the free jars', decision: true } as const;

/** A whole plan; `intro` is the prose under its title. */
const spec = (record: TriageRecord, intro = 'said'): string =>
  [
    '# Spec',
    intro,
    ...requiredSections(record.kind, triageDepth(record)).flatMap(name => [
      `## ${name}`,
      name === 'Decisions' ? '- as it was [rule]' : 'said',
      '',
    ]),
  ].join('\n');

/** The spec's wiring with a made-up plugin that adds `lines` to a plan and `sentences` after the owner's yes. */
const rig = (given: readonly PlacePlanLine[], sentences: readonly string[] = []) => {
  /** What the plugin says now; a test changes it between two versions. */
  const plugin = { lines: given };
  const record = triage();
  const world = workWorld([
    boardTask({
      askedBy: 'person',
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: 'A7' } },
    }),
  ]);
  const asked: PlacePlan[] = [];
  const said: PlaceSaid[] = [];
  const told: string[] = [];
  const raised: { markdown?: string }[] = [];
  const wiring = specWiring({
    tell: async (_lead, line) => void told.push(line),
    lines: { judge: async () => 'tell' },
    places: {
      planLines: async plan => {
        asked.push(plan);
        return plugin.lines.map(line => ({ ...line, by: 'shelves' }));
      },
      says: async one => {
        said.push(one);
        return sentences;
      },
    },
    ports: {
      store: world.store,
      clock: world.ports.clock,
      names: world.ports.names,
      machineId: world.ports.machineId,
      serial: world.ports.serial,
      valid: (task: never) => task,
      actorOf: async () => ({ kind: 'owner' }) as never,
      reviews: world.reviews,
    } as never,
    host: world.board,
    door: doorTo({ raiseAgenda: async input => (raised.push(input as never), 'A9') as never }),
    asks: {
      find: async () => ({ rows: [] }) as never,
      show: async () => undefined,
      close: async () => undefined,
      closeIfRevision: async () => ({ consumed: false }),
      topicFields: async () => undefined,
    },
  });
  const markdown = () => world.store.cards.get(F1)?.work?.spec?.markdown ?? '';
  return { plugin, asked, said, told, raised, record, wiring, markdown };
};

describe('what other plugins add to a plan, at the moment it is written', () => {
  it('should be asked for once, with the version it becomes, and stand in the stored text', async () => {
    const { asked, wiring, record, markdown } = rig([STAYS, REACHES]);
    const answer = await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    should(asked).have.length(1);
    should(asked[0]).containEql({ version: 1 });
    should(asked[0]?.task).containEql({ kind: 'task', id: 'F1' });
    should(markdown()).containEql(`## ${ADDED_SECTION}\n\n- ${STAYS.text}\n- ${REACHES.text} (new)`);
    // A decision of a plugin brings the plan to the owner as one the plan makes itself does.
    should(answer.approval.reasons.map(reason => reason.code)).containEql('new-decision');
    await wiring.service.write(F1, { markdown: markdown() }, OWNER);
    should(asked[1]?.version).equal(2);
    should(markdown().split(ADDED_SECTION)).have.length(2);
  });

  it('should leave the plan with the version that no longer has it, and so its decision too', async () => {
    const { plugin, wiring, record, markdown } = rig([REACHES]);
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    plugin.lines = [];
    const answer = await wiring.service.write(F1, { markdown: markdown() }, OWNER);
    should(markdown()).not.containEql(REACHES.text);
    should(answer.approval.reasons.map(reason => reason.code)).not.containEql('new-decision');
  });

  it('should not take a row the ferret wrote there itself: it says so and stores nothing', async () => {
    const { wiring, record, markdown } = rig([STAYS]);
    const own = `${spec(record)}\n## ${ADDED_SECTION}\n\n- Mine\n`;
    await should(wiring.service.write(F1, { markdown: own }, OWNER)).be.rejectedWith(ADDED_SECTION_SENTENCE);
    should(markdown()).equal('');
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    // The section is behind the goal now, not last: a row of its own goes INTO it.
    const added = markdown().replace(`- ${STAYS.text}\n`, `- ${STAYS.text}\n- Mine\n`);
    should(added).not.equal(markdown());
    await should(wiring.service.write(F1, { markdown: added }, OWNER)).be.rejectedWith(ADDED_SECTION_SENTENCE);
    should(markdown()).not.containEql('Mine');
  });

  it('should leave the stored text as it was written when no plugin adds a line', async () => {
    const { wiring, record, markdown } = rig([]);
    const answer = await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    should(markdown()).not.containEql(ADDED_SECTION);
    should(answer.approval.reasons.map(reason => reason.code)).not.containEql('new-decision');
  });

  it('should be left out where the plan has no room for it', async () => {
    const long = Array.from({ length: 6 }, (_, at) => ({ text: `Shelf ${String(at)} ${'tea '.repeat(70)}end` }));
    const { wiring, record, markdown } = rig(long);
    const room = MAX_WORK_SPEC_BYTES - new TextEncoder().encode(spec(record, '')).length - 1_000;
    const plan = spec(record, 'so '.repeat(Math.floor(room / 3)).trim());
    await wiring.service.write(F1, { markdown: plan }, OWNER);
    should(markdown().length).be.aboveOrEqual(plan.length);
    should(markdown()).not.containEql(ADDED_SECTION);
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    should(markdown()).containEql(ADDED_SECTION);
  });

  it('should be asked for again when a change of mind writes another plan, and not when the plan stays', async () => {
    const { asked, wiring, record, markdown } = rig([STAYS]);
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    await wiring.service.approve(F1, {}, OWNER);
    await wiring.service.supersede(F1, { words: 'smaller' }, OWNER);
    should(asked).have.length(1);
    should(markdown()).containEql(STAYS.text);
    await wiring.service.approve(F1, {}, OWNER);
    await wiring.service.supersede(F1, { words: 'other', markdown: spec(record, 'other') }, OWNER);
    should(asked.map(plan => plan.version)).eql([1, 3]);
  });
});

describe('what other plugins say after the owner’s yes', () => {
  it('should stand at the end of the one line the task’s ferret is sent', async () => {
    const { said, told, wiring, record } = rig([], ['Do not leave the shelf Tea.', 'Green only.']);
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    should(said).have.length(0);
    await wiring.service.approve(F1, {}, OWNER);
    should(told).have.length(1);
    should(told[0]).startWith('The owner approved the spec of &F1 (version 1)');
    should(told[0]).endWith(' Do not leave the shelf Tea. Green only.');
    should(said).have.length(1);
    should(said[0]).containEql({ verb: 'approved', stage: 'work' });
  });

  it('should say nothing where the owner wants a change', async () => {
    const { said, told, wiring, record } = rig([], ['never']);
    await wiring.service.write(F1, { markdown: spec(record) }, OWNER);
    await wiring.service.change(F1, { version: 1, text: 'smaller' }, OWNER, 'r1');
    should(said).have.length(0);
    should(told[0]).containEql('smaller');
    should(told[0]).not.containEql('never');
  });
});

describe('the line to its ferret, which the chat reads', () => {
  const plan = async (sentences: readonly string[] = []) => {
    const made = rig([], sentences);
    await made.wiring.service.write(F1, { markdown: spec(made.record) }, OWNER);
    return made;
  };

  it('should be the sentences the chat’s rows are written over', async () => {
    const yes = await plan();
    await yes.wiring.service.approve(F1, {}, OWNER);
    const words = await plan();
    await words.wiring.service.approve(F1, { note: 'With a list.\n\nAnd in red.' }, OWNER);
    const change = await plan();
    await change.wiring.service.change(F1, { version: 1, text: 'Smaller. Write a new version. Please!' }, OWNER, 'r1');
    const park = await plan();
    await park.wiring.service.park(F1, { version: 1, note: 'After the rain' }, OWNER, 'r1');
    for (const [name, { told }] of [
      ['a yes to a plan', yes],
      ['a yes to a plan with words', words],
      ['a change of a plan', change],
      ['a plan put aside with words', park],
    ] as const)
      should(told).eql([LINES[name]?.message]);
  });

  it('should end with the owner’s words, and what another plugin says stands before them', async () => {
    const { told, wiring } = await plan(['Do not leave the shelf Tea.']);
    await wiring.service.approve(F1, { note: 'In red.' }, OWNER);
    should(told[0]).containEql(' Do not leave the shelf Tea. They wrote something with the yes');
    should(told[0]).endWith('> In red.');
  });
});
