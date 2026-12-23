import { describe, it } from 'bun:test';
import should from 'should';
import type { FollowingClient } from '../../src/lib/client.ts';
import { TOOL_NOT_SENT, TOOL_UNKNOWN, toolFailure, withToolAnswers } from '../../src/lib/tool-answers.ts';

const withCode = (code: string): Error => Object.assign(new Error('fetch failed'), { cause: { code } });
const named = (name: string): Error => Object.assign(new Error('the operation timed out'), { name });

const clientFailingWith = (error: unknown): FollowingClient =>
  ({ tool: async () => Promise.reject(error), call: async () => 'kept' }) as unknown as FollowingClient;

describe('what a failed tool call tells the model', () => {
  it('should say NOT sent for a connection that was refused, whatever the runtime calls it', () => {
    for (const code of ['ECONNREFUSED', 'ConnectionRefused', 'FailedToOpenSocket', 'DaemonStarting'])
      should(toolFailure(withCode(code))).have.property('message', TOOL_NOT_SENT);
  });

  it('should say UNKNOWN, and not sent again, for a connection that was reset or a call past its deadline', () => {
    for (const error of [
      withCode('ECONNRESET'),
      withCode('UND_ERR_SOCKET'),
      named('TimeoutError'),
      named('AbortError'),
    ])
      should(toolFailure(error)).have.property('message', TOOL_UNKNOWN);
    should(TOOL_UNKNOWN)
      .match(/may or may not have run/u)
      .and.match(/NOT sent again/u);
    should(TOOL_NOT_SENT)
      .match(/NOT sent/u)
      .and.match(/safe to try again/u);
  });

  it('should keep the error as the cause, and leave the daemon’s own answers and every other failure as they are', () => {
    const refused = withCode('ECONNREFUSED');
    should(toolFailure(refused)).have.property('cause', refused);
    const answered = Object.assign(new Error('forbidden'), { status: 403 });
    should(toolFailure(answered)).equal(answered);
    const guard = new Error('this tool is person-only');
    should(toolFailure(guard)).equal(guard);
    should(toolFailure('plain text')).equal('plain text');
    should(toolFailure(null)).equal(null);
  });

  it('should say, for a client that was updated under it, that trying again at once will not help and what does', () => {
    const updated = Object.assign(new Error('The machine was updated while this fy command was running'), {
      code: 'machine_updated',
    });
    const said = toolFailure(updated) as Error;
    should(said.message)
      .match(/NOT sent/u)
      .and.match(/right away will not help/u)
      .and.match(/restarted/u);
    should(said.message).not.match(/run the command again/u);
    should(said).have.property('cause', updated);
  });

  it('should word a tool call that fails and change nothing else of the client', async () => {
    const client = withToolAnswers(clientFailingWith(withCode('ECONNREFUSED')));
    await client.tool('agenda_list').then(
      () => should.fail(undefined, undefined, 'it should have failed'),
      (error: Error) => should(error.message).equal(TOOL_NOT_SENT),
    );
    should(await client.call('x')).equal('kept');
    const fine = withToolAnswers({ tool: async (name: string, input?: unknown) => ({ name, input }) } as never);
    should(await fine.tool('t', { a: 1 })).eql({ name: 't', input: { a: 1 } });
  });
});

describe('what a tool call that was tried more than once says', () => {
  it('should say NOT sent only when the last answer is a refusal, and a try that was dropped is never NOT sent', () => {
    // A tool call is not repeatable: the transport tries again only while every try so far was refused, so a refusal as the
    // last outcome means every try was refused. A try that was dropped ends the trying and says UNKNOWN.
    const refusedThenDropped = Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNRESET' } });
    should(toolFailure(refusedThenDropped)).have.property('message', TOOL_UNKNOWN);
    should(toolFailure(withCode('ECONNREFUSED'))).have.property('message', TOOL_NOT_SENT);
  });
});
