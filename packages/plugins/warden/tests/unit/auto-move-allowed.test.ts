import { describe, it } from 'bun:test';
import should from 'should';
import { allowedMove } from '../../daemon/lib/auto-move-allowed.ts';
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

  it('should name nothing for a source that is no runtime here', () => {
    should(
      allowedMove(world({ 'claude-a-login': true, 'claude-b-login': true }), 'claude-z-wrapper', target),
    ).be.undefined();
  });

  it('should propose, not move, onto the row a key got by itself unless the owner marked that key too', () => {
    // Arrange: both logins sit on a third harness (the adapter keeps such a harness word as it is: no family can equal it,
    // so a Claude Code or Codex ferret is never moved onto it); the row of the paid key is the one that key got by itself.
    const third = 'opencode' as unknown as ReturnType<typeof runtime>['harness'];
    const own = runtime('plan-key', { harness: third, credential: { id: 'plan-key-login', store: 'ferretry' } });
    const derived = runtime('paid-key', { harness: third, credential: { id: 'paid-key-login', store: 'ferretry' } });
    const marked = (marks: Readonly<Record<string, boolean>>) =>
      facts({
        runtimes: [own, derived],
        credentials: Object.entries(marks).map(([id, on]) => credential(id, on ? { allowAutoMove: true } : {})),
        tools: [tool('claude', true)],
      });
    // Act + Assert
    should(
      allowedMove(marked({ 'plan-key-login': true, 'paid-key-login': false }), 'plan-key-wrapper', derived),
    ).be.undefined();
    should(
      allowedMove(marked({ 'plan-key-login': true, 'paid-key-login': true }), 'plan-key-wrapper', derived),
    ).deepEqual({ from: 'plan-key-login', to: 'paid-key-login' });
  });
});
