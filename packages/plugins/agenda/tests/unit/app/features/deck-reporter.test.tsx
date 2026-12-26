/**
 * THE DECK REPORTER: the one Later an item hands its deck. A press takes the page's live act at that instant (`capture`: none = refused, no
 * fallback) and the bar keeps exactly that act for Undo and Change, so a newer render or a page that now says no Later never repoints it.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { useState } from 'react';
import { DeckReporter } from '../../../../app/features/deck/deck-reporter.tsx';
import type { AskDeckSeam, DeckFact, LaterAct } from '../../../../app/features/deck/deck-seam.ts';
import { mountShell, spin } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Lets the page settle until the condition holds (bounded, no clock). */
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 50 && !done(); turn += 1) await spin();
  expect(done()).toBe(true);
};

describe('the reporter of an item to its deck', () => {
  const act =
    (calls: (string | null)[], tag: string, outcome: 'sent' | 'refuse' = 'sent'): LaterAct =>
    async until => {
      calls.push(`${tag}:${until}`);
      if (outcome === 'refuse') throw new Error('refused');
      return { kept: true, outcome: Promise.resolve('sent') };
    };
  const setup = (first: LaterAct | null) => {
    const facts: DeckFact[] = [];
    const seam = { facts: (fact: DeckFact) => void facts.push(fact) } as unknown as AskDeckSeam;
    const control: { set: (next: LaterAct | null) => void } = { set: () => undefined };
    function Page() {
      const [later, setLater] = useState<LaterAct | null>(() => first);
      control.set = next => setLater(() => next);
      return <DeckReporter deck={seam} id="A1" later={later} version="1:" />;
    }
    return { facts, control, Page };
  };
  const last = (facts: DeckFact[]): DeckFact => facts.at(-1) as DeckFact;
  /** The act a press took from a fact; a fact with none, or another version, is a test failure here. */
  const acted = (fact: DeckFact): LaterAct => {
    const taken = fact.capture();
    if (taken === null || taken === 'changed') throw new Error(`nothing captured: ${taken}`);
    return taken;
  };

  it('the act a press captured keeps working for Undo and Change after the page says no Later, and after it is gone', async () => {
    const calls: (string | null)[] = [];
    const { facts, control, Page } = setup(act(calls, 'a'));
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    const pressed = acted(last(facts));
    await pressed('t1');
    await interact(() => control.set(null));
    await until(() => last(facts).later === null);
    await pressed('t2');
    await mounted?.unmount();
    mounted = null;
    await pressed(null);
    expect(calls).toEqual(['a:t1', 'a:t2', 'a:null']);
  });

  it('a newer act on the page never repoints the captured one; a new press gets the newer', async () => {
    const calls: (string | null)[] = [];
    const { facts, control, Page } = setup(act(calls, 'old'));
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    const pressed = acted(last(facts));
    await interact(() => control.set(act(calls, 'new')));
    await spin();
    await pressed('t1');
    await acted(last(facts))('t2');
    expect(calls).toEqual(['old:t1', 'new:t2']);
  });

  it('a page that says no Later: a new press captures nothing and the item cannot be put off, nothing is sent', async () => {
    const calls: (string | null)[] = [];
    const { facts, control, Page } = setup(act(calls, 'a'));
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    const early = last(facts);
    await interact(() => control.set(null));
    await until(() => last(facts).later === null);
    expect(early.capture()).toBeNull();
    await expect(early.later?.('t1')).rejects.toThrow('cannot be put off');
    expect(last(facts).capture()).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a refused first press keeps nothing for a later press', async () => {
    const calls: (string | null)[] = [];
    const { facts, control, Page } = setup(act(calls, 'a', 'refuse'));
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    await expect(acted(last(facts))('t1')).rejects.toThrow('refused');
    await interact(() => control.set(null));
    await until(() => last(facts).later === null);
    expect(last(facts).capture()).toBeNull();
    expect(calls).toEqual(['a:t1']);
  });

  it('a version drawn before its fact is published: the old fact captures nothing (changed), so no newer act is taken for it', async () => {
    const calls: (string | null)[] = [];
    const facts: DeckFact[] = [];
    const seam = { facts: (fact: DeckFact) => void facts.push(fact) } as unknown as AskDeckSeam;
    const control: { next: (version: string) => void } = { next: () => undefined };
    function Page() {
      const [version, setVersion] = useState('1:');
      control.next = next => setVersion(next);
      return <DeckReporter deck={seam} id="A1" later={act(calls, version)} version={version} />;
    }
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    const published = last(facts);
    expect(published.capture()).not.toBeNull();
    await interact(() => control.next('2:'));
    await until(() => last(facts).version === '2:');
    expect(published.capture()).toBe('changed');
    expect(typeof last(facts).capture()).toBe('function');
    expect(calls).toEqual([]);
  });

  it('says so when an item never had a Later', async () => {
    const { facts, Page } = setup(null);
    mounted = await mountShell(<Page />);
    await spin();
    expect(last(facts).later).toBeNull();
    expect(last(facts).capture()).toBeNull();
  });
});
