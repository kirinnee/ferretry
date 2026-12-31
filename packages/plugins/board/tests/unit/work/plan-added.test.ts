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

  it('should stand right behind the goal, before the next section, and read back as it was said', () => {
    const plan = '## Intent\n\nA\n\n## Goal\n\nShow the day.\n\n## Done when\n\n- G1: b\n';
    const text = withAdded(plan, [STAYS, REACHES]);
    should(text).equal(
      `## Intent\n\nA\n\n## Goal\n\nShow the day.\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n- ${REACHES.text} (new)\n\n## Done when\n\n- G1: b\n`,
    );
    should(addedIn(text)).eql([STAYS, REACHES]);
    // The next version says less: the section is gone, the rest as it was.
    should(withAdded(text, [])).equal(plan);
    // A goal that is the last section: the section follows it at the end.
    should(withAdded('## Goal\n\nG\n', [STAYS])).equal(`## Goal\n\nG\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n`);
  });

  it('should stand after a fenced block of the goal that holds a line of "## ", and leave a fenced copy of the section alone', () => {
    const block = '```md\n## Done when\n- not a heading\n```';
    const plan = `## Goal\n\nShow the day.\n\n${block}\n\n## Done when\n\n- G1: b\n`;
    const text = withAdded(plan, [STAYS]);
    should(text).equal(
      `## Goal\n\nShow the day.\n\n${block}\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n\n## Done when\n\n- G1: b\n`,
    );
    should(withAdded(text, [])).equal(plan);
    // A copy of the section inside a fence is the ferret's code, not ours: it is neither read nor taken out.
    const quoted = `## Goal\n\nA\n\n\`\`\`md\n## ${ADDED_SECTION}\n\n- shown as an example\n\`\`\`\n`;
    should(addedIn(quoted)).eql([]);
    should(withAdded(quoted, [])).equal(quoted);
  });

  it('should keep a longer fence open until one as long closes it, and a fence of the other kind does not close it', () => {
    const block = '````md\n```\n## Done when\n~~~\n## Where it stands\n- inside\n````';
    const plan = `## Goal\n\nShow the day.\n\n${block}\n\n## Done when\n\n- G1: b\n`;
    const text = withAdded(plan, [STAYS]);
    should(text).equal(
      `## Goal\n\nShow the day.\n\n${block}\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n\n## Done when\n\n- G1: b\n`,
    );
    should(withAdded(text, [])).equal(plan);
    should(addedIn(text)).eql([STAYS]);
  });

  it("should leave a ferret's own prose under the same heading as it was written, with and without lines of ours", () => {
    const own = `## Goal\n\nG\n\n## ${ADDED_SECTION}\n\nToday the button is on two pages.\n\n## Done when\n\n- G1: b\n`;
    should(withAdded(own, [])).equal(own);
    should(addedIn(own)).eql([]);
    const both = withAdded(own, [STAYS]);
    should(both).containEql(`## ${ADDED_SECTION}\n\nToday the button is on two pages.`);
    should(addedIn(both)).eql([STAYS]);
    should(withAdded(both, [])).equal(own);
  });

  it('should take the old name out when a stored plan is written again, and write the new one once, at the new place', () => {
    const old = `## Goal\n\nG\n\n## Done when\n\n- G1: b\n\n## Also in this plan\n\n- ${STAYS.text}\n- ${REACHES.text} (new)\n`;
    should(addedIn(old)).eql([STAYS, REACHES]);
    const again = withAdded(old, [STAYS, REACHES]);
    should(again.split('Also in this plan')).have.length(1);
    should(again.split(`## ${ADDED_SECTION}`)).have.length(2);
    should(again).equal(
      `## Goal\n\nG\n\n## ${ADDED_SECTION}\n\n- ${STAYS.text}\n- ${REACHES.text} (new)\n\n## Done when\n\n- G1: b\n`,
    );
    should(withAdded(old, [])).equal('## Goal\n\nG\n\n## Done when\n\n- G1: b\n');
    // A plan with both names loses both.
    should(withAdded(`${old}\n## ${ADDED_SECTION}\n\n- x\n`, [])).equal('## Goal\n\nG\n\n## Done when\n\n- G1: b\n');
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
