/**
 * THE PAIRING CODE NEVER REACHES AN OUTPUT (the bad-network rig, `tests/realworld/bad-network/phone.ts`): Playwright prints the
 * full URL it was given in a failed navigation's call log, and a pairing link's fragment is a live one-time code. The rig must
 * open the pair page WITHOUT the fragment, set it in the page, and replace any pairing error before it can be printed.
 */
import { describe, expect, test } from 'bun:test';
import { pairPhone, scrubbed } from '../../realworld/bad-network/phone.ts';
import type { World } from '../../realworld/bad-network/world.ts';

const CODE = 'S3CR3T-ONE-TIME-CODE-123456';
const FRAGMENT = `v1;url=http%3A%2F%2F127.0.0.1%3A9;code=${CODE};fp=ABCDEF`;

/** A world whose phone fails the way Playwright does: the error carries the exact URL the call was given. */
const fakeWorld = (calls: string[]): World => {
  const page = {
    goto: async (url: string) => {
      calls.push(`goto ${url}`);
      throw new Error(
        `page.goto: net::ERR_CONNECTION_REFUSED at ${url}\nCall log:\n  - navigating to "${url}", waiting until "load"`,
      );
    },
    evaluate: async (_run: unknown, argument: string) => {
      calls.push(`evaluate ${argument}`);
      throw new Error(`page.evaluate: failed with ${argument}`);
    },
  };
  return {
    phone: async () => ({ context: {}, page }),
    // The old, code-in-URL spelling: a rig that still used it would hand the code to \`page.goto\`.
    pairLink: async () => `http://127.0.0.1:1/pair#${FRAGMENT}`,
    pairTarget: async () => ({ url: 'http://127.0.0.1:1/pair', fragment: FRAGMENT, code: CODE }),
  } as unknown as World;
};

describe('pairing a phone in the rig', () => {
  test('a forced navigation failure leaves no code in the error, its stack or its cause', async () => {
    const calls: string[] = [];
    const failure = await pairPhone(fakeWorld(calls)).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    const error = failure as Error;
    const everything = [error.message, error.stack ?? '', String(error.cause ?? ''), JSON.stringify(error)].join('\n');
    expect(everything).not.toContain(CODE);
    expect(everything).not.toContain('code=');
    expect(everything).not.toContain(FRAGMENT);
    expect(error.message).toContain('pairing the phone failed');
  });

  test('the page is opened WITHOUT the fragment: the code never goes through page.goto', async () => {
    const calls: string[] = [];
    await pairPhone(fakeWorld(calls)).catch(() => undefined);
    const goto = calls.find(call => call.startsWith('goto '));
    expect(goto).toBe('goto http://127.0.0.1:1/pair');
    expect(goto).not.toContain('#');
    expect(goto).not.toContain(CODE);
  });

  test('scrubbed removes the code, the fragment and anything after #v1;', () => {
    const text = scrubbed(new Error(`at http://x/pair#${FRAGMENT} and ${CODE} and "http://y/pair#v1;code=OTHER"`), [
      FRAGMENT,
      CODE,
    ]);
    expect(text).not.toContain(CODE);
    expect(text).not.toContain('OTHER');
    expect(text).not.toContain('v1;code');
  });
});
