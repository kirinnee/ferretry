import { describe, expect, it } from 'bun:test';
import { showSignIn } from '../../../cli/lib/show-sign-in.ts';
import { LoginsCommandError } from '../../../cli/lib/ports.ts';
import type { LoginView } from '../../../contract/index.ts';
import { fakeWorld, login, loginList } from './fakes.ts';

const ENDED = {
  word: 'needs_sign_in',
  label: 'Needs sign-in',
  reason: 'refresh_expired',
  explanation: 'The sign-in ended.',
  lastCheckInconclusive: false,
};

/** What the command answers for `args` on a machine with `logins`, and every daemon call it made. */
const run = async (args: readonly string[], ...logins: LoginView[]) => {
  const world = fakeWorld({ gateway: { logins: () => loginList(...logins) } });
  let refused: unknown;
  await showSignIn(world.deps, { args, options: {} }).catch((error: unknown) => (refused = error));
  return {
    said: world.out.lines.map(line => line.text).join('\n'),
    refused,
    calls: world.gateway.calls.map(call => call.name),
  };
};

describe('fy show sign-in', () => {
  it('reads the logins, writes nothing, and says in one sentence what the chat now shows', async () => {
    const { said, calls, refused } = await run(['claude-you'], login({ status: ENDED }));
    expect(said).toBe('This chat now shows where to sign in to claude-you.');
    expect(calls).toEqual(['logins']);
    expect(refused).toBeUndefined();
  });

  it('with no name: the one that waits, all that wait by name, or none', async () => {
    expect((await run([], login(), login({ id: 'b', status: ENDED }))).said).toContain('sign in to b.');
    expect((await run([], login({ status: ENDED }), login({ id: 'b', status: ENDED }))).said).toBe(
      'This chat now shows 2 logins to sign in to: claude-you, b.',
    );
    expect((await run([], login())).said).toBe('No login needs a sign-in.');
  });

  it('says it when the login works, is a key, or can not be signed in to here', async () => {
    expect((await run(['claude'], login())).said).toBe(
      'claude-you is signed in. This chat now shows where to sign it in again.',
    );
    expect((await run(['claude-you'], login({ store: 'environment', status: ENDED }))).said).toBe(
      'This chat now shows where to add the key of claude-you.',
    );
    expect((await run(['claude-you'], login({ store: 'environment' }))).said).toContain('is a key, not a sign-in');
    const reason = 'It reads a token file.';
    expect((await run(['claude-you'], login({ status: ENDED, signIn: { available: false, reason } }))).said).toBe(
      `claude-you can not be signed in to here. ${reason}`,
    );
  });

  it('refuses a name nobody has, naming the logins there are, and no email', async () => {
    const { refused, said } = await run(['gemini'], login());
    expect(refused).toBeInstanceOf(LoginsCommandError);
    expect(String(refused)).toContain('No login or tool here is called "gemini". The logins are: claude-you.');
    expect(`${said}${String(refused)}`).not.toContain('@');
    expect(String((await run(['x'])).refused)).toContain('There is no login yet.');
  });
});
