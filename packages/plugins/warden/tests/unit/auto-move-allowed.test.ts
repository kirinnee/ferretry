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
});
