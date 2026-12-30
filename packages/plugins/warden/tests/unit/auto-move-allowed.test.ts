import { describe, it } from 'bun:test';
import should from 'should';
import { allowedMove, askedWhy } from '../../daemon/lib/auto-move-allowed.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const world = (marks: Readonly<Record<string, boolean | undefined>>) =>
  facts({
    runtimes: [runtime('claude-a'), runtime('claude-b')],
    credentials: ['claude-a-login', 'claude-b-login'].flatMap(id =>
      marks[id] === undefined ? [] : [credential(id, marks[id] === true ? { allowAutoMove: true } : {})],
    ),
    tools: [tool('claude', true)],
  });
const target = runtime('claude-b');

describe('allowedMove', () => {
  it('should name both logins when both carry the owner’s mark', () => {
    // Act + Assert
    should(
      allowedMove(world({ 'claude-a-login': true, 'claude-b-login': true }), 'claude-a-wrapper', target),
    ).deepEqual({
      from: 'claude-a-login',
      to: 'claude-b-login',
    });
    // A source named by its runtime name reads the same as one named by its wrapper.
    should(
      allowedMove(world({ 'claude-a-login': true, 'claude-b-login': true }), 'claude-a', target),
    ).not.be.undefined();
  });

  it('should name nothing when either login, or both, is unmarked', () => {
    should(
      allowedMove(world({ 'claude-a-login': true, 'claude-b-login': false }), 'claude-a-wrapper', target),
    ).be.undefined();
    should(
      allowedMove(world({ 'claude-a-login': false, 'claude-b-login': true }), 'claude-a-wrapper', target),
    ).be.undefined();
    should(
      allowedMove(world({ 'claude-a-login': false, 'claude-b-login': false }), 'claude-a-wrapper', target),
    ).be.undefined();
  });

  it('should name nothing for a login Logins did not list: a mark that cannot be proved is no mark', () => {
    should(allowedMove(world({ 'claude-a-login': true }), 'claude-a-wrapper', target)).be.undefined();
    should(allowedMove(world({ 'claude-b-login': true }), 'claude-a-wrapper', target)).be.undefined();
  });

  describe('where the two go', () => {
    const at = (address?: string, more: object = {}) => ({
      allowAutoMove: true as const,
      ...(address === undefined ? {} : { goesTo: { address } }),
      ...more,
    });
    const pair = (from: object, to: object, more: object = {}) =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [credential('claude-a-login', from), credential('claude-b-login', to)],
        tools: [tool('claude', true)],
        ...more,
      });
    const GATE = 'https://gateway.example.com';

    it('should name no pair, and say why, when one goes through a gateway and the other does not; the same address or none on both moves', () => {
      for (const [from, to] of [
        [at(GATE), at()],
        [at(), at(GATE)],
        [at(GATE), at('https://other.example.com')],
        // Nobody said where one goes, or where both go: that is no "same place".
        [{ ...at(), goesTo: { unknown: true } }, at()],
        [
          { ...at(), goesTo: { unknown: true } },
          { ...at(), goesTo: { unknown: true } },
        ],
        // A yes in words on ONE of them is no yes to the other.
        [at(GATE, { moveSaid: true }), at()],
      ] as const) {
        const read = pair(from, to);
        should(allowedMove(read, 'claude-a', target)).be.undefined();
        should(askedWhy(read, 'claude-a', target)).deepEqual({ code: 'address' });
      }
      for (const [from, to] of [
        [at(GATE), at(GATE)],
        [at(), at()],
        [{ ...at(), goesTo: {} }, at()],
        [at(GATE, { moveSaid: true }), at(undefined, { moveSaid: true })],
      ] as const) {
        const read = pair(from, to);
        should(allowedMove(read, 'claude-a', target)).deepEqual({ from: 'claude-a-login', to: 'claude-b-login' });
        should(askedWhy(read, 'claude-a', target)).be.undefined();
      }
    });

    it('should say the hour, with its end where it is known, when one of them only waits for it; and nothing when one is off', () => {
      const later = { movesLater: true as const };
      should(askedWhy(pair(at(), later), 'claude-a', target)).deepEqual({ code: 'hour' });
      should(askedWhy(pair(later, later, { movesFrom: 5 }), 'claude-a', target)).deepEqual({ code: 'hour', from: 5 });
      should(askedWhy(pair({ ...later, goesTo: { address: GATE } }, later), 'claude-a', target)).deepEqual({
        code: 'address',
      });
      should(askedWhy(pair(later, {}), 'claude-a', target)).be.undefined();
      should(askedWhy(pair(at(), at()), 'claude-z', target)).be.undefined();
    });
  });

  it('should name nothing for a source that is no runtime here', () => {
    should(
      allowedMove(world({ 'claude-a-login': true, 'claude-b-login': true }), 'claude-z-wrapper', target),
    ).be.undefined();
  });
});
