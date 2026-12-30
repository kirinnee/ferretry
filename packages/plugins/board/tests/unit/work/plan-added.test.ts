import { describe, it } from 'bun:test';
import should from 'should';
import {
  ADDED_SECTION,
  addedIn,
  approvalInputOf,
  newDecisionsIn,
  undecidedIn,
  withAdded,
} from '../../../contract/index.ts';
import { planItemWords } from '../../../daemon/lib/work/plan-item.ts';

const PLAN =
  '## Intent\n\nShow the delivery day.\n\n## Done when\n\n- G1: the day is shown\n\n## Decisions\n\n- Red (owner)\n';
const STAYS = { text: 'Stays on the shelf Tea' };
const REACHES = { text: 'Reaches into Coffee: needs the free jars', decision: true } as const;

describe('what other plugins add to a plan', () => {
  it('should leave a plan nobody adds to as it was, to the letter', () => {
    for (const text of [PLAN, '', 'no heading\r\n\n\n']) should(withAdded(text, [])).equal(text);
    should(addedIn(PLAN)).eql([]);
    should(newDecisionsIn(PLAN)).eql([]);
  });

  it('should stand at the end of the text and read back as it was said', () => {
    const text = withAdded(PLAN, [STAYS, REACHES]);
    should(text.startsWith(PLAN.trimEnd())).equal(true);
    should(text.endsWith(`## ${ADDED_SECTION}\n\n- ${STAYS.text}\n- ${REACHES.text} (new)\n`)).equal(true);
    should(addedIn(text)).eql([STAYS, REACHES]);
  });

  it('should be replaced by what is said for the next version, and take nothing else with it', () => {
    const first = withAdded(PLAN, [STAYS, REACHES]);
    should(withAdded(first, [STAYS])).equal(withAdded(PLAN, [STAYS]));
    const moved = `## Intent\n\nA\n\n## ${ADDED_SECTION}\n\n- old\n\n## Done when\n\n- G1: b\n`;
    should(withAdded(moved, [STAYS])).equal(
      `## Intent\n\nA\n\n## Done when\n\n- G1: b\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n`,
    );
  });

  it('should be gone from the next version when nobody has anything to say any more', () => {
    const text = withAdded(withAdded(PLAN, [STAYS, REACHES]), []);
    should(text).equal(PLAN);
    should(newDecisionsIn(text)).eql([]);
  });

  it('should count a decision among the ones the owner has not made, and a plain line not', () => {
    const facts = { kind: 'make', riskTags: [] } as never;
    const told = withAdded(PLAN, [STAYS]);
    should([newDecisionsIn(told), approvalInputOf(facts, told).decisions]).eql([[], ['owner']]);
    const asked = withAdded(PLAN, [STAYS, REACHES]);
    should([newDecisionsIn(asked), undecidedIn(asked)]).eql([[REACHES.text], [REACHES.text]]);
    should(approvalInputOf(facts, asked).decisions).eql(['owner', 'new']);
  });

  it('should show the plain lines under the goals, and a decision where the owner is told to look', () => {
    const words = (markdown: string) =>
      planItemWords({ name: 'Delivery day', goal: '', markdown, riskTags: [], reasons: ['new-decision'] }).whereWeAre;
    should(words(PLAN)).not.containEql(STAYS.text);
    const shown = words(withAdded(PLAN, [STAYS, REACHES]));
    should(shown).containEql(`\n\n${STAYS.text}\n\n**Before you say yes:**`);
    should(shown.split(REACHES.text).length - 1).equal(1);
  });

  it('should keep the first page short: plain lines past 600 letters are counted, not shown', () => {
    const long = ['a', 'b', 'c'].map(letter => ({ text: letter.repeat(290) }));
    const { whereWeAre } = planItemWords({
      name: 'Delivery day',
      goal: '',
      markdown: withAdded(PLAN, long),
      riskTags: [],
      reasons: ['new-decision'],
    });
    should(whereWeAre).containEql(`${'b'.repeat(290)}\n\n1 more under "${ADDED_SECTION}" in the spec.`);
    should(whereWeAre).not.containEql('ccc');
  });
});
