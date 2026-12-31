import { describe, it } from 'bun:test';
import should from 'should';
import { ADDED_SECTION } from '../../../contract/index.ts';
import { fourInPlan } from '../../../daemon/lib/work/plan-four.ts';

const plan = (rest: string): string =>
  `## Goal\n\nShow the delivery day.\n\n${rest}## Done when\n\n- G1: the delivery day stands on the order\n`;

describe('the four in a plan, under the section plugins write', () => {
  it("a ferret's own prose under that heading is read like any other part", () => {
    should(fourInPlan(plan(`## ${ADDED_SECTION}\n\nWe delete all accounts.\n\n`))?.what).equal('deleting something');
  });

  it("a row a plugin wrote there is no plan of the ferret's: under either name it is not read", () => {
    const row = '- Crosses into Payments: charges the guests (new)\n\n';
    should(fourInPlan(plan(`## ${ADDED_SECTION}\n\n${row}`))).equal(undefined);
    should(fourInPlan(plan(`## Also in this plan\n\n${row}`))).equal(undefined);
  });
});
