/** input 197: Add skills knows the ferret's runtime, read from Runtimes' registry on the machine the page is under. */
import { describe, expect, it } from 'bun:test';
import { ScreenHrefProvider } from '@ferretry/app';
import { interact, mount, noteClientDaemon, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { RuntimeCatalogSchema, RuntimesChanged, type RuntimeView } from '@ferretry/plugin-runtimes/contract';
import { type FunctionComponent } from 'react';
import { accountSentence, PICK_A_PLACE } from '../../../../app/features/add-skills/add-skills-model.ts';
import { readRuntimeChoices, useRuntimeChoices } from '../../../../app/lib/runtime-choices.ts';
import { createAddSkillsScreen } from '../../../../app/views/add-skills-views.tsx';

/** One runtime as `GET /v1/runtimes` publishes it, to the wire schema so a contract change fails here. */
const runtime = (wrapper: string, profile = 'Default'): RuntimeView => ({
  id: `rt-${wrapper}`,
  name: wrapper,
  wrapper,
  harness: 'claude-code',
  credential: { id: `login-${wrapper}`, store: 'host', status: 'ready' },
  profile,
  stack: {
    harness: 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
});

const registry = (...runtimes: RuntimeView[]) => RuntimeCatalogSchema.parse({ format: 'present', runtimes });

const answering = (answer: () => unknown) => ({
  call: (async (route: string) => {
    expect(route).toBe('GET /v1/runtimes');
    return answer();
  }) as never,
});

describe('readRuntimeChoices', () => {
  it('names each runtime by the id and profile an install takes and the wrapper a ferret is known by', async () => {
    expect(await readRuntimeChoices(answering(() => registry(runtime('box', 'Work'), runtime('desk'))))).toEqual([
      { id: 'rt-box', wrapper: 'box', profile: 'Work', harness: 'claude-code' },
      { id: 'rt-desk', wrapper: 'desk', profile: 'Default', harness: 'claude-code' },
    ]);
  });

  it('refuses an answer that is not Runtimes’ registry', async () => {
    await expect(readRuntimeChoices(answering(() => ({})))).rejects.toThrow();
  });
});

function Probe({ client }: { readonly client: Parameters<typeof useRuntimeChoices>[0] }) {
  return (
    <p data-probe="">
      {useRuntimeChoices(client)
        .map(choice => choice.wrapper)
        .join(',') || 'none'}
    </p>
  );
}

describe('useRuntimeChoices', () => {
  it('offers the runtimes once read, and none while Runtimes cannot answer', async () => {
    const read = await mount(<Probe client={answering(() => registry(runtime('box')))} />);
    await settleUntil(() => document.querySelector('[data-probe]')?.textContent === 'box', 'the runtimes', interact);
    await read.unmount();
    const refused = await mount(
      <Probe
        client={answering(() => {
          throw new Error('Runtimes is off');
        })}
      />,
    );
    await interact(async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    });
    expect(document.querySelector('[data-probe]')?.textContent).toBe('none');
    await refused.unmount();
  });
});

describe('useRuntimeChoices follows new runtimes', () => {
  it('offers a runtime that appears after the first read, once the machine says its runtimes moved (red before: read once)', async () => {
    let now = registry(runtime('box'));
    const heard: ((payload: unknown) => void)[] = [];
    const calls: unknown[] = [];
    const client = {
      call: (async (route: string, init?: unknown) => {
        expect(route).toBe('GET /v1/runtimes');
        calls.push(init);
        return now;
      }) as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        if (event.name === RuntimesChanged.name) heard.push(listener);
        return () => undefined;
      }) as never,
    };
    const read = await mount(<Probe client={client} />);
    await settleUntil(() => document.querySelector('[data-probe]')?.textContent === 'box', 'the first read', interact);
    now = registry(runtime('box'), runtime('desk'));
    await interact(async () => {
      for (const listener of heard) listener({ runtimes: [], profiles: [], modelSets: [] });
    });
    // Nothing moved in the runtimes (only a profile): no read.
    expect(calls).toHaveLength(1);
    await interact(async () => {
      for (const listener of heard) listener({ runtimes: ['desk'], profiles: [], modelSets: [] });
    });
    await settleUntil(
      () => document.querySelector('[data-probe]')?.textContent === 'box,desk',
      'the new runtime',
      interact,
    );
    // The background read is quiet: it never opens the passkey dialog.
    expect(calls[1]).toMatchObject({ quiet: true });
    await read.unmount();
  });
});

describe('useRuntimeChoices: an event during the first read', () => {
  /** A client whose FIRST read is held and whose later reads answer `later` (a list, or an Error to fail). */
  const held = (later: () => unknown) => {
    let release: () => void = () => undefined;
    const open = new Promise<void>(resolve => (release = resolve));
    let asked = 0;
    const heard: ((payload: unknown) => void)[] = [];
    const client = {
      call: (async () => {
        asked += 1;
        if (asked === 1) {
          await open;
          return registry(runtime('box'));
        }
        const answer = later();
        if (answer instanceof Error) throw answer;
        return answer;
      }) as never,
      subscribe: ((event: { name: string }, listener: (payload: unknown) => void) => {
        if (event.name === RuntimesChanged.name) heard.push(listener);
        return () => undefined;
      }) as never,
    };
    const moved = () =>
      interact(async () => {
        for (const listener of heard) listener({ runtimes: ['desk'], profiles: [], modelSets: [] });
      });
    const releaseFirst = () =>
      interact(async () => {
        release();
        await new Promise(resolve => setTimeout(resolve, 10));
      });
    return { client, moved, releaseFirst, asked: () => asked };
  };
  const shown = (): string | null | undefined => document.querySelector('[data-probe]')?.textContent;

  it('the event read FAILS while the first is on its way: the first answer is still drawn (red before: it was thrown away)', async () => {
    const run = held(() => new Error('relay dropped'));
    const read = await mount(<Probe client={run.client} />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await run.moved();
    await settleUntil(() => run.asked() === 2, 'the event read is asked', interact);
    await run.releaseFirst();
    await settleUntil(() => shown() === 'box', 'the first answer', interact);
    await read.unmount();
  });

  it('the event read answers FIRST: its list stands, and the older first answer never lands over it', async () => {
    const run = held(() => registry(runtime('box'), runtime('desk')));
    const read = await mount(<Probe client={run.client} />);
    await settleUntil(() => run.asked() === 1, 'the first read is asked', interact);
    await run.moved();
    await settleUntil(() => shown() === 'box,desk', 'the event answer', interact);
    await run.releaseFirst();
    expect(shown()).toBe('box,desk');
    await read.unmount();
  });
});

describe('the Add skills screen reads the ferret’s runtime', () => {
  const scopeLine = async (answer: () => unknown): Promise<string | null | undefined> => {
    const client = {
      call: async (route: string) => (route === 'GET /v1/runtimes' ? answer() : {}),
      request: async () => ({ installs: [] }),
    } as never;
    noteClientDaemon(client, 'alpha');
    const Screen = createAddSkillsScreen(
      client,
      // A ferret in no registered folder, on the runtime `box`.
      () => '?folder=%2Fnowhere&runtime=box',
      () => ({ list: async () => [], browse: async () => ({ kind: 'refused' }) }) as never,
    ) as unknown as FunctionComponent<{ params: Record<string, string> }>;
    const view = await mount(
      <RouterProvider>
        <ScreenHrefProvider href={(daemon, plugin, screen) => `/d/${daemon}/${plugin}/${screen}`}>
          <Screen params={{ ferret: 'f1' }} />
        </ScreenHrefProvider>
      </RouterProvider>,
    );
    await settleUntil(() => document.querySelector('[data-add-skills-scope]') !== null, 'the page', interact);
    // Let the runtimes read land before the line is read.
    await interact(async () => {
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
    });
    const text = document.querySelector('[data-add-skills-scope]')?.textContent;
    await view.unmount();
    return text;
  };

  it('installs into this account when the machine names the ferret’s runtime', async () => {
    expect(await scopeLine(() => registry(runtime('box')))).toBe(
      `Installs into ${accountSentence('box')}. You can pick another place when you install.`,
    );
  });

  it('asks where in the install sheet when the machine names no such runtime', async () => {
    expect(await scopeLine(() => registry(runtime('desk')))).toBe(PICK_A_PLACE);
    expect(
      await scopeLine(() => {
        throw new Error('Runtimes is off');
      }),
    ).toBe(PICK_A_PLACE);
  });
});
