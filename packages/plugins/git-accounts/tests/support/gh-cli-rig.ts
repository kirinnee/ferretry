/**
 * `fy gh` over a scripted daemon client: every call is recorded (`calls`), the streams are captured (`out`, `err`), and a read of
 * any file or stdin the test did not script is remembered (`read()`). The pure cases are tests/unit/gh-shim.test.ts; the ones that
 * read REAL `.git` files are tests/integration/cli/gh-head-real.test.ts.
 */
import { ghVerbs } from '../../cli/gh.ts';

type GhCliCall = { route: string; body: unknown; timeoutMs?: number };

export function ghCli(
  answer: unknown,
  options: {
    env?: Record<string, string>;
    read?: Record<string, string>;
    exists?: string[];
    texts?: Record<string, string>;
  } = {},
) {
  const calls: GhCliCall[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let read = false;
  const context = {
    client: {
      call: async (route: string, request?: { body?: unknown; timeoutMs?: number }) => {
        calls.push({
          route,
          body: request?.body,
          ...(request?.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
        });
        return answer;
      },
    },
    io: { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text), isTty: false },
    env: options.env ?? { PWD: '/work/app' },
    readEnvironment: (names: readonly string[]) =>
      Object.fromEntries(
        names.flatMap(name => (options.read?.[name] === undefined ? [] : [[name, options.read[name]]])),
      ),
    exists: async (path: string) => options.exists?.includes(path) ?? false,
    // `fy gh` reads no file and no stdin: touching either fails the test.
    readText: async (path: string) => {
      if (options.texts?.[path] !== undefined) return options.texts[path];
      read = true;
      return '';
    },
    readBytes: async () => {
      read = true;
      return new Uint8Array();
    },
    stdin: () => {
      read = true;
      throw new Error('stdin');
    },
  };
  // The made-up paths here are not on the disk: a path is a regular file when the test says it holds text.
  const verbs = ghVerbs(context as never, {
    isOwnFile: async path => path.startsWith('/work/') && options.texts?.[path] !== undefined,
    isRegularFile: async path => options.exists?.includes(path) === true || options.texts?.[path] !== undefined,
  });
  return { verbs, calls, out, err, read: () => read };
}

/** A verb invocation as `fy` hands one: the raw words, and the parsed ones. */
export const ghInvocation = (words: string[], options: Record<string, string | boolean> = {}) => ({
  args: words,
  words,
  options,
});
