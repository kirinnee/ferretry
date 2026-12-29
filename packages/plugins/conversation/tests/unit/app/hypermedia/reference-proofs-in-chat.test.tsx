/**
 * The chat reads `&F12`, `^A3`, `/skill`, `%terminal:` and `%browser:` through their OWNERS' proofs (docs/reference-standard.md §6),
 * drawn by the real Durian reader over the surface the chat builds from them (`referenceProofProps` + `createReferenceAnswers`):
 * proved ones link, a closed shell or page is struck through, an unproved one is text; a read starts only for a text that holds
 * its kind; and one card moving draws the messages that name it and no other.
 */
import { describe, expect, it } from 'bun:test';
import {
  createReferenceAnswers,
  Markdown,
  type ReferenceProof,
  type ReferenceProofAnswer,
  type ReferenceProofKind,
  type ReferenceSurface,
  ReferenceSurfaceProvider,
  referenceProofProps,
} from '@ferretry/app';
import { interact, mount } from '@ferretry/app/testing';
import { type ComponentProps, Profiler, type ReactNode } from 'react';
import { HypermediaProse } from '../../../../app/hypermedia/hypermedia-prose.tsx';
import { inShell } from './surface-fixture.tsx';

type Known = Record<string, ReferenceProofAnswer['state']>;

/** One owner's proof: what it is asked, what it knows, and how to change its mind. */
const owner = (scope: 'machine' | 'ferret', initial: Known, href?: (key: string) => string) => {
  const listeners = new Set<() => void>();
  let known: Known = {};
  const events: string[] = [];
  const opened: string[] = [];
  const proof: ReferenceProof = {
    scope,
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      events.push('watch');
      known = initial;
      return () => events.push('release');
    },
    prove: key => (known[key] === undefined ? undefined : { key, state: known[key] }),
    ...(href === undefined ? {} : { href }),
    open: key => {
      opened.push(key);
    },
  };
  return {
    proof,
    events,
    opened,
    set: async (next: Known) => {
      known = next;
      await interact(async () => {
        for (const listener of [...listeners]) listener();
      });
    },
  };
};

const chat = () => {
  const navigated: string[] = [];
  const task = owner('machine', { F12: 'open' }, key => `/d/d1/board/${key}`);
  const ask = owner('machine', { A3: 'open', A4: 'open' }, key => `/d/d1/agenda/f1/${key}`);
  const skill = owner('ferret', { deploy: 'open' });
  const terminal = owner('ferret', { live: 'open', gone: 'closed' });
  const browser = owner('ferret', { app: 'open' });
  const pull = owner('ferret', { 'octo/demo#7:src/a.ts:10-12': 'open' }, key => `/d/d1/pulls/${key}`);
  const proofs: Partial<Record<ReferenceProofKind, ReferenceProof>> = {
    task: task.proof,
    attention: ask.proof,
    skill: skill.proof,
    terminal: terminal.proof,
    browser: browser.proof,
    pull: pull.proof,
  };
  const surface: ReferenceSurface = {
    ...referenceProofProps({ daemonId: 'd1', ferret: 'f1', proofs, onNavigate: to => void navigated.push(to) }),
    referenceAnswers: createReferenceAnswers(proofs, 'f1'),
  };
  return { surface, navigated, task, ask, skill, terminal, browser, pull };
};

const withSurface = (surface: ReferenceSurface, messages: ReactNode): ReactNode =>
  inShell(<ReferenceSurfaceProvider surface={surface}>{messages}</ReferenceSurfaceProvider>);

const linked = (root: ParentNode): string[] =>
  [...root.querySelectorAll('a[data-fy-reference]')].map(anchor => anchor.textContent ?? '');

describe('a chat message and the owners’ proofs', () => {
  it('links what each owner proves and leaves the rest as text, a closed shell struck through', async () => {
    const world = chat();
    const text = 'see &F12 and &F99, ^A3, /deploy, %terminal:live, %terminal:gone, %browser:app, %browser:nope';
    const view = await mount(withSurface(world.surface, <HypermediaProse text={text} />) as never);
    await interact(() => Promise.resolve());
    expect(linked(view.container)).toEqual(['&F12', '^A3', '/deploy', '%terminal:live', '%browser:app']);
    expect(view.container.querySelector('del, s')?.textContent).toContain('%terminal:gone');
    await view.unmount();
  });

  it('gives the owner’s address for a task, and a click navigates in-app and asks the owner again', async () => {
    const world = chat();
    const view = await mount(withSurface(world.surface, <HypermediaProse text="see &F12" />) as never);
    await interact(() => Promise.resolve());
    const anchor = view.container.querySelector('a[data-fy-reference]') as HTMLAnchorElement;
    expect(anchor.getAttribute('href')).toBe('/d/d1/board/F12');
    await interact(async () => {
      anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(world.navigated).toEqual(['/d/d1/board/F12']);
    await view.unmount();
  });

  it('gives the item’s own address for an ask in BOTH readers, so a middle click opens the item and not the chat again (N3)', async () => {
    const world = chat();
    const durian = await mount(withSurface(world.surface, <HypermediaProse text="see ^A3" />) as never);
    await interact(() => Promise.resolve());
    expect(durian.container.querySelector('a[data-fy-reference]')?.getAttribute('href')).toBe('/d/d1/agenda/f1/A3');
    await durian.unmount();
    const markdown = await mount(
      withSurface(
        world.surface,
        <Markdown {...(world.surface as Omit<ComponentProps<typeof Markdown>, 'text'>)} text="see ^A3" />,
      ) as never,
    );
    await interact(() => Promise.resolve());
    expect(markdown.container.querySelector('a[data-fy-reference]')?.getAttribute('href')).toBe('/d/d1/agenda/f1/A3');
    await markdown.unmount();
  });

  it('a pull request goes to its own address with its file and lines, in both readers; a repository nobody proves stays text', async () => {
    const world = chat();
    const text = 'see %pull:octo/demo#7:src/a.ts:10-12 and %pull:other/repo#7';
    for (const reader of [
      <HypermediaProse key="durian" text={text} />,
      <Markdown key="markdown" {...(world.surface as Omit<ComponentProps<typeof Markdown>, 'text'>)} text={text} />,
    ]) {
      world.navigated.length = 0;
      const view = await mount(withSurface(world.surface, reader) as never);
      await interact(() => Promise.resolve());
      expect(linked(view.container)).toEqual(['%pull:octo/demo#7:src/a.ts:10-12']);
      const anchor = view.container.querySelector('a[data-fy-reference]') as HTMLAnchorElement;
      expect(anchor.getAttribute('href')).toBe('/d/d1/pulls/octo/demo#7:src/a.ts:10-12');
      await interact(async () => {
        anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      });
      expect(world.navigated).toEqual(['/d/d1/pulls/octo/demo#7:src/a.ts:10-12']);
      expect(view.container.textContent).toContain('%pull:other/repo#7');
      await view.unmount();
    }
  });

  it('a loop has its page as address in both readers; a press shows it beside the chat, and goes to its page where no chat can show it', async () => {
    const loop = owner('machine', { L4: 'open' }, key => `/d/d1/loop/${key}`);
    const beside: string[] = [];
    let room = true;
    const proofs: Partial<Record<ReferenceProofKind, ReferenceProof>> = {
      loop: {
        ...loop.proof,
        here: key => {
          if (room) beside.push(key);
          return room;
        },
      },
    };
    const navigated: string[] = [];
    const surface: ReferenceSurface = {
      ...referenceProofProps({ daemonId: 'd1', ferret: 'f1', proofs, onNavigate: to => void navigated.push(to) }),
      referenceAnswers: createReferenceAnswers(proofs, 'f1'),
    };
    const text = 'see ~L4 and ~L5';
    for (const reader of [
      <HypermediaProse key="durian" text={text} />,
      <Markdown key="markdown" {...(surface as Omit<ComponentProps<typeof Markdown>, 'text'>)} text={text} />,
    ]) {
      beside.length = 0;
      navigated.length = 0;
      const view = await mount(withSurface(surface, reader) as never);
      await interact(() => Promise.resolve());
      expect(linked(view.container)).toEqual(['~L4']);
      const anchor = view.container.querySelector('a[data-fy-reference]') as HTMLAnchorElement;
      expect(anchor.getAttribute('href')).toBe('/d/d1/loop/L4');
      const press = () =>
        interact(async () => {
          anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
        });
      room = true;
      await press();
      expect([beside, navigated]).toEqual([['L4'], []]);
      room = false;
      await press();
      expect([beside, navigated]).toEqual([['L4'], ['/d/d1/loop/L4']]);
      await view.unmount();
    }
  });

  it('a card that went away since the paint opens nothing', async () => {
    const world = chat();
    const view = await mount(withSurface(world.surface, <HypermediaProse text="see &F12" />) as never);
    await interact(() => Promise.resolve());
    const anchor = view.container.querySelector('a[data-fy-reference]') as HTMLAnchorElement;
    await world.task.set({});
    await interact(async () => {
      anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    });
    expect(world.navigated).toEqual([]);
    expect(linked(view.container)).toEqual([]);
    await view.unmount();
  });

  it('a skill and a shell have no address: the owner opens them', async () => {
    const world = chat();
    const view = await mount(
      withSurface(world.surface, <HypermediaProse text="/deploy and %terminal:live" />) as never,
    );
    await interact(() => Promise.resolve());
    for (const anchor of view.container.querySelectorAll('a[data-fy-reference]'))
      await interact(async () => {
        anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      });
    expect(world.skill.opened).toEqual(['deploy']);
    expect(world.terminal.opened).toEqual(['live']);
    await view.unmount();
  });

  it('a chat with no reference starts no read', async () => {
    const world = chat();
    const view = await mount(
      withSurface(world.surface, <HypermediaProse text="nothing to link here, not even a path" />) as never,
    );
    await interact(() => Promise.resolve());
    for (const each of [world.task, world.ask, world.skill, world.terminal, world.browser, world.pull])
      expect(each.events).toEqual([]);
    await view.unmount();
  });

  it('only the kinds a text holds are read, once, and given back when the text goes', async () => {
    const world = chat();
    const view = await mount(
      withSurface(
        world.surface,
        <>
          <HypermediaProse text="see &F12" />
          <HypermediaProse text="and &F12 again" />
        </>,
      ) as never,
    );
    await interact(() => Promise.resolve());
    expect(world.task.events).toEqual(['watch']);
    expect(world.terminal.events).toEqual([]);
    await view.unmount();
    expect(world.task.events).toEqual(['watch']);
  });

  it('200 messages: one ask moves and only the messages that name it are drawn again', async () => {
    const world = chat();
    const draws = new Map<number, number>();
    const messages = Array.from({ length: 200 }, (_, index) => {
      const text = index === 5 ? 'raised ^A4' : index === 6 ? 'raised ^A3' : `message ${index} says nothing to link`;
      return (
        <Profiler id={String(index)} key={String(index)} onRender={() => draws.set(index, (draws.get(index) ?? 0) + 1)}>
          <HypermediaProse text={text} />
        </Profiler>
      );
    });
    const view = await mount(withSurface(world.surface, messages) as never);
    await interact(() => Promise.resolve());
    expect(linked(view.container)).toEqual(['^A4', '^A3']);
    const before = new Map(draws);
    await world.ask.set({ A3: 'open' });
    const moved = [...draws].filter(([index, count]) => count !== before.get(index)).map(([index]) => index);
    expect(moved).toEqual([5]);
    expect(linked(view.container)).toEqual(['^A3']);
    await view.unmount();
  });
});
