import { describe, it } from 'bun:test';
import should from 'should';
import { codeBoxes } from '../../../daemon/target/lib/code-boxes.ts';
import {
  INPUT_REFIND_MAX_CANDIDATES,
  type InputLocator,
  observeInputFields,
  refindInputFields,
} from '../../../daemon/target/lib/fields.ts';
import { FakeWorld } from '../../support/page-world.ts';

describe('re-finding a code box by what it is for (W0-7)', () => {
  /** A 2FA page: one code input, pointed at by a ref from the agent's snapshot. */
  function codeWorld() {
    const world = new FakeWorld();
    const code = world.element('aria-ref=e7', 21, [
      'type',
      'text',
      'name',
      'otp',
      'autocomplete',
      'one-time-code',
      'inputmode',
      'numeric',
    ]);
    return { world, code };
  }
  const pointer = { id: 'code', target: { kind: 'ref' as const, ref: 'e7' } };
  const look = async (world: FakeWorld) => {
    const result = await observeInputFields(world.subject, [pointer]);
    if (!result.ok) throw new Error('not observed');
    return result.facts;
  };
  const shown = (again: Awaited<ReturnType<typeof refindInputFields>>): [number | undefined, boolean] => [
    again.ok ? again.facts.fields[0]?.backendNodeId : undefined,
    again.ok && again.ambiguous === true,
  ];

  describe('a code box the page redrew with other attributes is found by what it is for', () => {
    const CODE = [
      'type',
      'text',
      'name',
      'otp',
      'autocomplete',
      'one-time-code',
      'inputmode',
      'numeric',
      'maxlength',
      '6',
    ];

    it('should find the ONE box that still says it is a one-time code, however its name and node changed', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'x9', 'autocomplete', 'one-time-code'] });

      should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, false]);
    });

    it('should prefer the box that says it is a code to one that is only shaped like it', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'x9', 'autocomplete', 'one-time-code'] });
      world.extra(78, ['type', 'text', 'name', 'otp', 'inputmode', 'numeric', 'maxlength', '6']);

      should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, false]);
    });

    it('should call two equally good boxes ambiguous, so nothing is typed', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'x9', 'autocomplete', 'one-time-code'] });
      world.extra(78, ['type', 'text', 'name', 'y8', 'autocomplete', 'one-time-code']);

      should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, true]);
    });

    it('should never pick a password box, a zip code or a hidden box', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'plain'], visible: true });
      world.extra(78, ['type', 'password', 'name', 'password', 'autocomplete', 'one-time-code']);
      world.extra(79, ['type', 'text', 'name', 'zipcode', 'inputmode', 'numeric', 'maxlength', '5']);
      world.extra(80, [...CODE], { visible: false });

      should(await refindInputFields(world.subject, before, [pointer])).eql({ ok: false, missing: 'code' });
    });
  });

  describe('what counts as a code box to re-find (W0-7b)', () => {
    it('should answer missing for a field that is not a code box, however many inputs look alike by name', async () => {
      const world = new FakeWorld();
      const email = world.element('aria-ref=e7', 21, ['type', 'text', 'name', 'email']);
      const before = await observeInputFields(world.subject, [pointer]);
      if (!before.ok) throw new Error('not observed');
      world.rerender(email, 77, { attributes: ['type', 'text', 'name', 'email2'] });
      world.extra(78, ['type', 'text', 'name', 'csrf_token']);
      world.extra(79, ['type', 'text', 'name', 'postal_code', 'inputmode', 'numeric', 'maxlength', '5']);

      should(await refindInputFields(world.subject, before.facts, [pointer])).eql({ ok: false, missing: 'code' });
    });

    it('should not count hidden inputs against the candidate cap', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'x9', 'autocomplete', 'one-time-code'] });
      for (let n = 0; n < INPUT_REFIND_MAX_CANDIDATES + 2; n += 1)
        world.extra(100 + n, ['type', 'hidden', 'name', `csrf${n}`]);

      should(shown(await refindInputFields(world.subject, before, [pointer]))).eql([77, false]);
    });

    it('should never pick a separated postal, zip or promo code box', async () => {
      const { world, code } = codeWorld();
      const before = await look(world);
      world.rerender(code, 77, { attributes: ['type', 'text', 'name', 'plain'] });
      world.extra(78, ['type', 'text', 'name', 'postal_code', 'inputmode', 'numeric', 'maxlength', '5']);
      world.extra(79, ['type', 'text', 'name', 'zip-code', 'inputmode', 'numeric', 'maxlength', '5']);
      world.extra(80, ['type', 'text', 'name', 'promo_code', 'inputmode', 'numeric', 'maxlength', '6']);

      should(await refindInputFields(world.subject, before, [pointer])).eql({ ok: false, missing: 'code' });
    });
  });

  describe('a code box swapped for an ordinary field that only shares an identifier', () => {
    const CODE_BOX = [
      'type',
      'text',
      'id',
      ':r3:',
      'name',
      'value',
      'autocomplete',
      'one-time-code',
      'aria-label',
      'Verification code',
    ];
    const swapped = async (replacement: string[]) => {
      const world = new FakeWorld();
      const code = world.element('aria-ref=e7', 21, CODE_BOX);
      const before = await look(world);
      world.rerender(code, 77, { attributes: replacement });
      return refindInputFields(world.subject, before, [pointer]);
    };

    it('should call it missing when only the id is shared (React useId reuse)', async () => {
      should(await swapped(['type', 'tel', 'id', ':r3:', 'aria-label', 'Phone number'])).eql({
        ok: false,
        missing: 'code',
      });
    });

    it('should call it missing when only the name is shared', async () => {
      should(await swapped(['type', 'text', 'name', 'value', 'aria-label', 'Email'])).eql({
        ok: false,
        missing: 'code',
      });
    });

    it('should call it missing when the replacement is a password box in upper case', async () => {
      should(
        await swapped(['type', 'PASSWORD', 'autocomplete', 'one-time-code', 'aria-label', 'Verification code']),
      ).eql({
        ok: false,
        missing: 'code',
      });
    });

    it('should still find a replacement that says it is for a code', async () => {
      should(shown(await swapped(['type', 'text', 'name', 'verification_code']))).eql([77, false]);
    });
  });

  describe('codeBoxes, on its own', () => {
    /** `count` inputs; each `nth(i)` names itself so `observe` can answer for it. */
    const inputsOf = (count: number): InputLocator =>
      ({ count: async () => count, nth: (index: number) => ({ index }) as unknown as InputLocator }) as InputLocator;
    const search = async (
      count: number,
      answer: (index: number) => Promise<unknown>,
      overrides: { frameOrigin?: string } = {},
    ) => {
      const { world } = codeWorld();
      const base = (await look(world)).fields[0];
      if (base === undefined) throw new Error('no field');
      const facts = (index: number) => ({ ...base, backendNodeId: 100 + index, ...overrides });
      return codeBoxes({
        inputs: inputsOf(count),
        want: base,
        maxCandidates: 3,
        observe: async input => {
          const index = (input as unknown as { index: number }).index;
          const got = await answer(index);
          return got === undefined ? undefined : facts(index);
        },
        sameNode: (left, right) => left.backendNodeId === right.backendNodeId,
      });
    };

    it('should find the box and say the search was undisturbed', async () => {
      const result = await search(1, async () => true);

      should(result.disturbed).equal(false);
      should(result.matches.map(match => match.backendNodeId)).eql([100]);
    });

    it('should look at no more than the cap and call the search disturbed', async () => {
      const looked: number[] = [];
      const result = await search(INPUT_REFIND_MAX_CANDIDATES + 5, async index => {
        looked.push(index);
        return true;
      });

      should(result.disturbed).equal(true);
      should(looked).eql([0, 1, 2]);
    });

    it('should call the search disturbed when an input cannot be proved, and still return the others', async () => {
      const result = await search(2, async index => {
        if (index === 0) throw new Error('identity not proved');
        return true;
      });

      should(result.disturbed).equal(true);
      should(result.matches.map(match => match.backendNodeId)).eql([101]);
    });

    it('should call the search disturbed when the same node is met twice', async () => {
      const { world } = codeWorld();
      const base = (await look(world)).fields[0];
      if (base === undefined) throw new Error('no field');

      const result = await codeBoxes({
        inputs: inputsOf(2),
        want: base,
        maxCandidates: 3,
        observe: async () => base,
        sameNode: (left, right) => left.backendNodeId === right.backendNodeId,
      });

      should(result.disturbed).equal(true);
    });

    it('should leave out an input of another frame origin', async () => {
      const result = await search(2, async () => true, { frameOrigin: 'https://elsewhere.example' });

      should(result.matches).eql([]);
    });
  });
});
