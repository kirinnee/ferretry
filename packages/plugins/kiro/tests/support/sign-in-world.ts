/**
 * A KIRO THAT SHOWS ITS SIGN-IN SCREEN, in memory: the words and signs `kiro-cli login --use-device-flow` 3.11.1 printed (2026-12-28), an
 * answer to `whoami` a case sets, and a clock a case moves. No program runs and every value is made up. The same screens run for real, as a
 * stand-in under a real terminal, in the integration tier.
 */
import type { KiroSignInWay } from '../../contract/index.ts';
import type { KiroSignInChild } from '../../daemon/lib/sign-in-child.ts';
import { KiroSignInFlow } from '../../daemon/lib/sign-in-flow.ts';

export const MENU = ['Use with Builder ID', 'Use with Google', 'Use with GitHub', 'Use with Your Organization'];
export const CODE = 'ABCD-EFGH';
export const LINKS: Readonly<Record<KiroSignInWay, string>> = {
  google: `https://app.kiro.dev/account/device?user_code=${CODE}&login_provider=google`,
  github: `https://app.kiro.dev/account/device?user_code=${CODE}&login_provider=github`,
  'builder-id': `https://view.awsapps.com/start/#/device?user_code=${CODE}`,
};

export const menuText = (marked: number, items: readonly string[] = MENU): string =>
  items
    .map((item, at) => `${at === marked ? `\u001b[32m❯\u001b[0m \u001b[36m${item}\u001b[0m` : `  ${item}`}\r\n`)
    .join('');
/** How 3.11.1 takes the four lines away before it draws them again, sign for sign. */
export const REDRAW = `\u001b[4A${'\r\u001b[2K\u001b[1B'.repeat(4)}\u001b[4A`;
export const titleText = (title = 'Select login method'): string => `\u001b[?25l \u001b[1m${title}\u001b[0m\r\n`;
export const grantText = (picked: string, link?: string): string => {
  const chosen = `\u001b[4A\u001b[0J\u001b[32m✔\u001b[0m \u001b[1mSelect login method\u001b[0m · ${picked}\r\n`;
  if (picked === 'Use with Builder ID')
    return `${chosen}\r\nConfirm the following code in the browser\r\nCode: \u001b[1m${CODE}\u001b[0m\r\n\r\nOpen this URL: ${link ?? LINKS['builder-id']}`;
  const name = picked.replace('Use with ', '');
  return `${chosen}\r\nTo sign in with ${name}, visit:\r\n  \u001b[4m${link ?? LINKS[name === 'Google' ? 'google' : 'github']}\u001b[0m\r\nAnd confirm the code: \u001b[1m${CODE}\u001b[0m\r\n\r\n▰▱▱▱▱▱▱ Waiting for authorization...\r`;
};

export function signInWorld(
  options: {
    readonly items?: readonly string[];
    readonly title?: string;
    readonly link?: string;
    readonly version?: string;
    /** What Kiro says it picked, when it is not what was pressed. */
    readonly says?: string;
    readonly installed?: boolean;
    readonly spawnFails?: Error;
    /** It shows nothing at all. */
    readonly silent?: boolean;
    readonly spends?: 'this-computer' | 'key';
    /** The setting cannot be turned on. */
    readonly refused?: string;
    readonly takeBackFails?: boolean;
    readonly permit?: () => { end(): void } | undefined;
    readonly slowAsk?: Promise<void>;
  } = {},
) {
  const log: string[] = [];
  const pressed: string[] = [];
  const warned: string[] = [];
  /** Every time this computer's setting was asked for a change, whether or not it made one. */
  const touched: string[] = [];
  let signedIn: 'yes' | 'no' | 'unknown' = 'no';
  let spends = options.spends ?? 'key';
  let marked = false;
  let print: (chunk: string) => void = () => undefined;
  let exit: (code: number) => void = () => undefined;
  let whenEnded: () => void = () => undefined;
  let now = Date.parse('2026-12-28T18:00:00Z');
  const timers = new Set<{ readonly due: number; readonly run: () => void }>();
  let at = 0;

  const flow = new KiroSignInFlow({
    program: async () =>
      options.installed === false ? undefined : { binary: '/pinned/kiro-cli', version: options.version ?? '3.11.1' },
    spawn: async (_binary, onOutput, account): Promise<KiroSignInChild> => {
      if (options.spawnFails !== undefined) throw options.spawnFails;
      log.push(account === undefined ? 'spawn' : `spawn ${account}`);
      print = onOutput;
      at = 0;
      const exited = new Promise<number>(resolve => {
        exit = resolve;
      });
      if (options.silent !== true) queueMicrotask(() => print(titleText(options.title) + menuText(0, options.items)));
      return {
        write: key => {
          pressed.push(key);
          if (key === '\r') print(grantText(options.says ?? MENU[at] ?? '', options.link));
          else {
            at += key === '\u001b[B' ? 1 : -1;
            print(REDRAW + menuText(at, options.items));
          }
          return true;
        },
        end: async () => {
          log.push('end');
          whenEnded();
          exit(143);
        },
        exited,
      };
    },
    ask: async account => {
      log.push(account === undefined ? 'ask' : `ask ${account}`);
      await options.slowAsk;
      return signedIn;
    },
    signedIn: () => void log.push('noted'),
    setting: {
      get spends() {
        return spends;
      },
      press: async () => {
        touched.push('press');
        if (options.refused !== undefined) return { ok: false, reason: options.refused };
        if (spends === 'this-computer') return { ok: true };
        log.push('press');
        marked = true;
        spends = 'this-computer';
        return { ok: true };
      },
      keep: async () => {
        touched.push('keep');
        log.push('keep');
        marked = false;
      },
      takeBack: async () => {
        touched.push('take-back');
        if (options.takeBackFails === true) return false;
        if (!marked) return true;
        log.push('take-back');
        marked = false;
        spends = 'key';
        return true;
      },
    },
    nowMs: () => now,
    after: (ms, run) => {
      const timer = { due: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
    warn: (message, fields) => void warned.push(JSON.stringify([message, fields ?? {}])),
  });
  const turn = async (): Promise<void> => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  };
  /** Moves the clock, one due timer after the other. */
  const pass = async (ms: number): Promise<void> => {
    const until = now + ms;
    for (;;) {
      await turn();
      const next = [...timers].filter(timer => timer.due <= until).sort((a, b) => a.due - b.due)[0];
      if (next === undefined) break;
      timers.delete(next);
      now = Math.max(now, next.due);
      next.run();
    }
    now = until;
    await turn();
  };
  const permit = options.permit ?? (() => ({ end: () => void log.push('act-ended') }));
  return {
    flow,
    log,
    pressed,
    warned,
    touched: () => [...touched],
    pass,
    turn,
    timers,
    spends: () => spends,
    print: (chunk: string) => print(chunk),
    exit: (code: number) => exit(code),
    signIn: (answer: 'yes' | 'no' | 'unknown') => {
      signedIn = answer;
    },
    onEnd: (run: () => void) => {
      whenEnded = run;
    },
    start: (way: KiroSignInWay = 'google', by = 'phone', account?: string) => flow.start(by, way, permit, account),
    /** Started, and far enough that the link stands (or it has failed). */
    link: async (way: KiroSignInWay = 'google', by = 'phone') => {
      await flow.start(by, way, permit);
      await pass(2_000);
      return flow.view(by);
    },
  };
}
