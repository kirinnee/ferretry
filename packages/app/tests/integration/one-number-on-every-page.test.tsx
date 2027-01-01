import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, mount, noteClientDaemon } from '@ferretry/app/testing';
import { LoginChanged } from '@ferretry/plugin-logins/contract';
import { login, loginList } from '../../../plugins/logins/tests/unit/cli/fakes.ts';
import loginsHalf from '../../../plugins/logins/app/index.ts';
import { SignInsTab } from '../../../plugins/logins/app/features/sign-ins-tab.tsx';
import { HomeLeftPanel } from '../../../plugins/logins/app/home/home-left-panel.tsx';
import { HomeLogins } from '../../../plugins/logins/app/lib/home-logins-store.ts';
import { useUsageRows } from '../../../plugins/runtimes/app/hooks/use-usage-rows.ts';
import usageHalf from '../../../plugins/usage/app/index.ts';

/**
 * ONE LOGIN, ONE NUMBER, EVERYWHERE: the places that draw a login's number stand side by side in one document, each as its plugin draws
 * it. The computer's number moves; at its one word all of them change, with no reload and no timer run out.
 */

ensureDom();
const REFILLS = Date.now() + 3 * 86_400_000;
const iso = (ms: number): never => new Date(ms).toISOString() as never;

const world = () => {
  const held = { used: 37, readAt: Date.now() - 60_000, reads: [] as string[] };
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const answers: Record<string, () => unknown> = {
    'GET /v1/logins': () =>
      loginList(
        login({
          id: 'work',
          store: 'ferretry',
          usage: {
            fiveHour: {},
            weekly: { usedPercent: held.used, resetsAt: iso(REFILLS) },
            source: 'claude-statusline',
            at: iso(held.readAt),
          },
        }),
      ),
    'GET /v1/usage': () => ({
      at: iso(Date.now()),
      stale: false,
      accounts: [
        { agent: 'work', weeklyPercent: held.used, weeklyResetAt: REFILLS, readAt: iso(held.readAt), authOk: true },
      ],
    }),
  };
  const call = async (route: string): Promise<unknown> => {
    held.reads.push(route);
    const answer = answers[route];
    if (answer === undefined) throw new Error(`no answer for ${route}`);
    return answer();
  };
  const client = {
    call,
    conditional: call,
    keeps: () => false,
    subscribe: (event: { readonly name: string }, listener: (payload: unknown) => void) => {
      const all = listeners.get(event.name) ?? new Set();
      all.add(listener);
      listeners.set(event.name, all);
      return () => void all.delete(listener);
    },
  } as never;
  noteClientDaemon(client, 'alpha');
  return {
    held,
    client,
    say: () => {
      for (const listener of listeners.get(LoginChanged.name) ?? []) listener({ loginId: 'work', change: 'status' });
    },
  };
};

const settle = () => interact(() => new Promise(resolve => setTimeout(resolve, 40)));

function NewFerret({ client }: { readonly client: never }) {
  const rows = useUsageRows(client) as unknown as { readonly rows?: readonly { weeklyPercent?: number }[] };
  return <p>{JSON.stringify(rows)}</p>;
}

let unmount: (() => Promise<unknown> | unknown) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
});

describe('one login’s number on every open page', () => {
  it('changes on all of them at the computer’s word, with no page left on the old one', async () => {
    const { held, client, say } = world();
    expect(loginsHalf).toBeDefined();
    const usage = (
      usageHalf as unknown as {
        build(context: unknown): {
          panels: Record<string, (props: never) => never>;
          screens: Record<string, () => never>;
        };
      }
    ).build({ client });
    const home = new HomeLogins(
      client,
      {
        now: () => Date.now(),
        schedule: (run: () => void) => {
          const id = setTimeout(run, 0);
          return () => clearTimeout(id);
        },
      } as never,
      undefined,
    );
    const places: Record<string, () => unknown> = {
      'side bar': () => usage.panels.quota?.({ login: 'work' } as never),
      composer: () => usage.panels['composer-quota']?.({ account: { agent: 'work' } } as never),
      Status: () => usage.screens.status?.(),
      Logins: () => <SignInsTab client={client} />,
      Home: () => <HomeLeftPanel client={client} store={home} />,
      'New ferret and the move page': () => <NewFerret client={client} />,
    };
    const view = await mount(
      <>
        {Object.entries(places).map(([name, draw]) => (
          <section data-place={name} key={name}>
            {draw() as never}
          </section>
        ))}
      </>,
    );
    unmount = () => view.unmount();
    await settle();
    await settle();
    // What a place says of the week: what was used, or what is left of it, in its words or in its labels.
    const says = (name: string, used: number): boolean => {
      const html = view.container.querySelector(`[data-place="${name}"]`)?.outerHTML ?? '';
      return new RegExp(`(?<![\\d.])(?:${String(used)}|${String(100 - used)})(?![\\d.])\\s*(?:%|,|\\})`, 'u').test(
        html.replace(/(?:width|height|left|offset|dash[a-z]*)[^;"]*[;"]/gu, ''),
      );
    };
    const standing = (used: number) => Object.fromEntries(Object.keys(places).map(name => [name, says(name, used)]));
    const all = (value: boolean) => Object.fromEntries(Object.keys(places).map(name => [name, value]));
    if (process.env.SHOW_PLACES === '1')
      for (const name of Object.keys(places))
        console.log(
          `PLACE ${name}: ${(view.container.querySelector(`[data-place="${name}"]`)?.textContent ?? '').slice(0, 300)}`,
        );
    expect(standing(37)).toEqual(all(true));

    Object.assign(held, { used: 58, readAt: Date.now() });
    const before = held.reads.length;
    await interact(say);
    await settle();
    expect(standing(58)).toEqual(all(true));
    expect(standing(37)).toEqual(all(false));
    // The word costs reads of this computer's own lists alone, each place at most one.
    expect(held.reads.slice(before).filter(route => !['GET /v1/logins', 'GET /v1/usage'].includes(route))).toEqual([]);
    expect(held.reads.length - before).toBeLessThanOrEqual(Object.keys(places).length);
  });
});
