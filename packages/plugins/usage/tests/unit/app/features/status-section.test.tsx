import type { Instant } from '@ferretry/std';
import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { readAgoWords } from '@ferretry/app/ui';
import type { ViewPlace } from '@ferretry/app';
import { ensureDom, render, runAsync, WithViewPlace } from '@ferretry/app/testing';
import { LoginChanged, type LoginList, type LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { useState } from 'react';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import manifest from '../../../../manifest.ts';
import { StatusSection, type StatusSectionProps } from '../../../../app/features/status/status-section.tsx';
import { daemonConnection } from '../support/shell.ts';

/** How old an open page lets its list grow, and how long it waits after a read that failed. */
const LIST_OLD_MS = 2 * 60_000;
const TRY_AGAIN_MS = 60_000;

/** Invented computers and logins only. */
const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const DAY = 86_400_000;
const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'a' });

const HOUR = 3_600_000;
const claude = (
  id: string,
  used: number,
  extra: Partial<LoginView> = {},
  readAt: number | undefined = undefined,
): LoginView =>
  sampleLogin(id, {
    store: 'ferretry',
    label: id,
    usage: {
      fiveHour: {},
      weekly: { usedPercent: used, resetsAt: new Date(NOW + DAY).toISOString() as Instant },
      ...(readAt === undefined ? {} : { at: new Date(readAt).toISOString() as Instant }),
    },
    ...extra,
  });
const list = (...logins: LoginView[]): LoginList => ({ format: 1, machine: 'x', logins }) as LoginList;

beforeAll(() => {
  ensureDom();
});

const renderers: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const renderer of renderers) renderer.unmount();
  });
  renderers.length = 0;
});
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (node !== null && typeof node === 'object' && 'children' in node)
    return textOf((node as { children: unknown }).children);
  return '';
};
const mount = async (request: StatusSectionProps['request'], checkLogin?: StatusSectionProps['checkLogin']) => {
  const renderer = render(
    <StatusSection
      checkLogin={checkLogin ?? (async () => Promise.reject(new Error('no check here')))}
      connection={connection}
      now={() => new Date(NOW)}
      request={request}
      timeZone="UTC"
    />,
  );
  renderers.push(renderer);
  for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
  return textOf(renderer.toJSON());
};

describe('Status: what is left, over all logins', () => {
  it('says it is reading before the first answer, and when the logins cannot be read', async () => {
    const reading = await mount(() => new Promise(() => undefined));
    expect(reading).toContain('Reading your logins');
    const failed = await mount(async () => {
      throw new Error('down');
    });
    expect(failed).toContain('Could not read your logins just now.');
  });

  it('with no login at all, says so and offers the way to add one: a link to Logins, not a sentence to obey', async () => {
    const renderer = render(
      <StatusSection
        checkLogin={async () => Promise.reject(new Error('no check here'))}
        connection={connection}
        now={() => new Date(NOW)}
        request={async () => list()}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    const text = textOf(renderer.toJSON());
    expect(text).toContain('No logins yet.');
    expect(text).toContain('Add a login');
    expect(text).not.toContain('Add one in Logins');
    const link = renderer.root.findAll(node => node.type === 'a');
    expect(link).toHaveLength(1);
    expect(String(link[0]?.props.href)).toContain('/settings/logins/logins');
  });

  it('draws the one total, a bar for each plan and a row for each login, named by its email', async () => {
    const text = await mount(async () =>
      list(
        claude('ada', 60, { email: 'ada@studio.example' }),
        // the wire refuses a harness Logins has no behaviour for, so this row skips the schema
        { ...sampleLogin('agy', { store: 'host' }), harness: 'antigravity', harnesses: ['antigravity'] } as never,
      ),
    );
    expect(text).toContain('40%');
    expect(text).toContain('left this week');
    expect(text).toContain('ada@studio.example');
    expect(text).toContain('Antigravity');
    // No total over makers, and the one that cannot tell is a quiet block of its own.
    expect(text).not.toContain('over all logins');
    expect(text).toContain('No numbers from these');
  });

  it('says how a Claude number is made: weighed by plan size behind a (i), or counted as equal naming the login whose plan is not known', async () => {
    const planned = (id: string, used: number, planType: string | undefined): LoginView => {
      const base = claude(id, used);
      return { ...base, status: { ...base.status, ...(planType === undefined ? {} : { planType }) } };
    };
    const weighed = await mount(async () => list(planned('big', 80, 'ultra'), planned('small', 20, 'pro')));
    // The credits are the one number: weighed by plan (Ultra 10, Pro 1) with the unit said, and no second percent beside it.
    expect(weighed).toContain('2.8 of 11 credits left');
    expect(weighed).toContain('1 credit = a week of Claude Pro ($20)');
    expect(weighed).not.toContain('Counted as equal');
    const equal = await mount(async () => list(planned('big', 80, 'ultra'), planned('small', 20, undefined)));
    // A login whose plan is not known stands apart, named, in no total.
    expect(equal).toContain('Size not known for Claude · small: counted apart');
    expect(equal).not.toContain('Weighed by plan size');
  });

  it('counts a Codex Pro and a Claude Pro login in ONE unit, Codex by price, with the same words at both makers', async () => {
    const codexPro = (id: string, used: number, planType: string): LoginView => {
      const base = claude(id, used, { harness: 'codex', harnesses: ['codex'] });
      return { ...base, status: { ...base.status, planType } };
    };
    const claudePro = claude('cl', 50);
    const withPlan: LoginView = { ...claudePro, status: { ...claudePro.status, planType: 'pro' } };
    const text = await mount(async () => list(withPlan, codexPro('cx', 60, 'pro'), codexPro('cy', 20, 'team')));
    // Claude Pro: 1 credit, half left. Codex pro (Pro 200) is 10 credits, 40% left = 4 of 10; the team login stands apart.
    expect(text).toContain('0.5 of 1 credit left');
    expect(text).toContain('4 of 10 credits left');
    expect(text).toContain('Codex by price: OpenAI does not say how big each plan is.');
    expect(text).toContain('Size not known for');
    expect(text.match(/1 credit = a week of Claude Pro \(\$20\)/gu)).toHaveLength(2);
    expect(text).not.toContain('a week of Plus');
  });

  it('names a login by its short name where the daemon sent no email', async () => {
    const text = await mount(async () => list(claude('ada', 60)));
    expect(text).toContain('Claude · ada');
    expect(text).not.toContain('@');
  });

  it('says what refills next over every login, and the number after it', async () => {
    const text = await mount(async () => list(claude('ada', 60)));
    expect(text).toContain('40% becomes 100%');
  });

  it('says "not known yet" when no login has a refresh time, never nothing', async () => {
    const bare = sampleLogin('ada', {
      store: 'ferretry',
      label: 'ada',
      usage: { fiveHour: {}, weekly: { usedPercent: 60 } },
    });
    const text = await mount(async () => list(bare));
    expect(text).toContain('Next refresh: not known yet');
    expect(text).not.toContain('nothing more to give back');
  });

  it('says "not known yet" for one login at 40% with no time beside a full one with a time, and "All full" when all are full', async () => {
    const bare = (id: string, used: number) =>
      sampleLogin(id, { store: 'ferretry', label: id, usage: { fiveHour: {}, weekly: { usedPercent: used } } });
    const mixed = await mount(async () => list(bare('ada', 60), claude('bea', 0)));
    expect(mixed).toContain('Next refresh: not known yet');
    expect(mixed).not.toContain('nothing more to give back');
    const full = await mount(async () => list(claude('ada', 0, {}, undefined)));
    expect(full).toContain('All full, nothing to refresh.');
  });

  it('draws no "Check now" when nothing is waiting to be read, and one when something is', async () => {
    const none = await mount(async () => list(claude('ada', 60)));
    expect(none).not.toContain('Check now');
    const waiting = await mount(async () => list(sampleLogin('main', { store: 'ferretry', label: 'main' })));
    expect(waiting).toContain('Check now');
    expect(waiting).toContain('Not known yet');
  });
});

describe('the card keeps its order', () => {
  it('the read time and "Check now" on top, then the week, then what the next refresh gives', async () => {
    const text = await mount(async () =>
      list(claude('ada', 60, {}, NOW - 2 * 60_000), sampleLogin('main', { store: 'ferretry', label: 'main' })),
    );
    const at = (word: string) => text.indexOf(word);
    expect(at('Read 2 min ago')).toBeGreaterThan(-1);
    expect(at('Read 2 min ago')).toBeLessThan(at('Check now'));
    expect(at('Check now')).toBeLessThan(at('40%'));
    expect(at('40%')).toBeLessThan(at('40% becomes'));
  });
});

describe('a number is never shown without its time', () => {
  it('says when the numbers were read, in words', () => {
    expect(readAgoWords(1000, 1000 + 20_000)).toBe('Read just now');
    expect(readAgoWords(0, 2 * 60_000 + 5_000)).toBe('Read 2 min ago');
    expect(readAgoWords(0, 59 * 60_000)).toBe('Read 59 min ago');
    expect(readAgoWords(0, 3 * 3_600_000 + 60_000)).toBe('Read 3 h ago');
    expect(readAgoWords(5_000, 1_000)).toBe('Read just now');
  });

  it('says the age of the OLDEST counted reading, never the moment the page asked', async () => {
    const renderer = render(
      <StatusSection
        checkLogin={async () => Promise.reject(new Error('no check here'))}
        connection={connection}
        now={() => new Date(NOW)}
        request={async () => list(claude('ada', 60, {}, NOW - 5 * HOUR), claude('bo', 40, {}, NOW - 60_000))}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    expect(textOf(renderer.toJSON())).toContain('Read 5 h ago');
    expect(textOf(renderer.toJSON())).not.toContain('Read just now');
  });

  it('says no time at all where a counted reading has no known age, and days past a day', async () => {
    const none = render(
      <StatusSection
        checkLogin={async () => Promise.reject(new Error('no check here'))}
        connection={connection}
        now={() => new Date(NOW)}
        request={async () => list(claude('ada', 60), claude('bo', 40, {}, NOW - 60_000))}
        timeZone="UTC"
      />,
    );
    renderers.push(none);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    expect(textOf(none.toJSON())).not.toContain('Read ');
    expect(readAgoWords(0, 2 * 24 * HOUR + HOUR)).toBe('Read 2 days ago');
    expect(readAgoWords(0, 25 * HOUR)).toBe('Read 1 day ago');
  });

  it('draws the time on the page, and reads again when the tab is shown again after a while', async () => {
    let clock = NOW;
    let reads = 0;
    const renderer = render(
      <StatusSection
        checkLogin={async () => Promise.reject(new Error('no check here'))}
        connection={connection}
        now={() => new Date(clock)}
        request={async () => {
          reads += 1;
          return list(claude('ada', reads === 1 ? 60 : 20, {}, clock));
        }}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    expect(textOf(renderer.toJSON())).toContain('Read just now');
    expect(textOf(renderer.toJSON())).toContain('40%');
    clock += 10 * 60_000;
    await runAsync(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    expect(reads).toBe(2);
    expect(textOf(renderer.toJSON())).toContain('80%');
  });
});

/** Lets every read that is under way land. */
const settle = async () => {
  for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
};

describe('an open page follows the computer', () => {
  const rests = {
    word: 'refresh_due',
    label: 'Refresh due',
    reason: 'access_expired_refreshable',
    explanation: 'x',
    lastCheckInconclusive: false,
  } as const;
  it('a key renewed by a ferret while the page is open: the sentence goes and Check now is back by itself', async () => {
    let listener: (() => void) | undefined;
    let now = claude('ada', 60, { status: rests }, NOW - 26 * HOUR);
    const renderer = render(
      <StatusSection
        checkLogin={async () => Promise.reject(new Error('no check here'))}
        connection={connection}
        events={{
          subscribe: (event, heard) => {
            expect(event.name as string).toBe(LoginChanged.name);
            listener = () => heard({ loginId: 'ada', change: 'status' } as never);
            return () => undefined;
          },
        }}
        now={() => new Date(NOW)}
        request={async () => list(now)}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    await settle();
    expect(textOf(renderer.toJSON())).toContain('Read 1 day ago, read again when a ferret uses it');
    expect(textOf(renderer.toJSON())).not.toContain('Check now');
    now = claude('ada', 60, {}, NOW - 2 * HOUR);
    await runAsync(async () => {
      listener?.();
      await Promise.resolve();
    });
    await settle();
    expect(textOf(renderer.toJSON())).not.toContain('when a ferret uses it');
    expect(textOf(renderer.toJSON())).toContain('Check now');
  });

  it('a list that is two minutes old is read again without a press, once; a failed read keeps the old one and is tried again a minute later', async () => {
    let clock = NOW;
    let reads = 0;
    const ticks: (() => void)[] = [];
    const real = globalThis.setInterval;
    globalThis.setInterval = ((fn: () => void) => {
      ticks.push(fn);
      return 0;
    }) as never;
    try {
      const renderer = render(
        <StatusSection
          checkLogin={async () => Promise.reject(new Error('no check here'))}
          connection={connection}
          now={() => new Date(clock)}
          request={async () => {
            reads += 1;
            if (reads === 3 || reads === 4) throw new Error('down');
            return list(claude('ada', reads === 1 ? 60 : 20, {}, clock));
          }}
          timeZone="UTC"
        />,
      );
      renderers.push(renderer);
      await settle();
      const after = async (ms: number) => {
        clock += ms;
        await runAsync(async () => {
          ticks.at(-1)?.();
          await Promise.resolve();
        });
        await settle();
        return reads;
      };
      expect(await after(LIST_OLD_MS - 1)).toBe(1);
      expect(await after(1)).toBe(2);
      expect(textOf(renderer.toJSON())).toContain('80%');
      expect(await after(LIST_OLD_MS)).toBe(3);
      expect(await after(30_000)).toBe(3);
      expect(textOf(renderer.toJSON())).toContain('80%');
      expect(await after(30_000)).toBe(4);
      expect(await after(30_000)).toBe(4);
      expect(await after(30_000)).toBe(5);
      expect(textOf(renderer.toJSON())).toContain('Read just now');
      expect(await after(60_000)).toBe(5);
    } finally {
      globalThis.setInterval = real;
    }
  });
});

describe('a Status page whose very first read failed', () => {
  it('tries again by itself a minute later and then shows the logins', async () => {
    let clock = NOW;
    let reads = 0;
    const ticks: (() => void)[] = [];
    const real = globalThis.setInterval;
    globalThis.setInterval = ((fn: () => void) => {
      ticks.push(fn);
      return 0;
    }) as never;
    try {
      const renderer = render(
        <StatusSection
          checkLogin={async () => Promise.reject(new Error('no check here'))}
          connection={connection}
          now={() => new Date(clock)}
          request={async () => {
            reads += 1;
            if (reads === 1) throw new Error('down');
            return list(claude('ada', 20, {}, clock));
          }}
          timeZone="UTC"
        />,
      );
      renderers.push(renderer);
      await settle();
      const after = async (ms: number) => {
        clock += ms;
        await runAsync(async () => {
          ticks.at(-1)?.();
          await Promise.resolve();
        });
        await settle();
        return reads;
      };
      expect(textOf(renderer.toJSON())).toContain('Could not read your logins');
      expect(await after(TRY_AGAIN_MS - 1)).toBe(1);
      expect(await after(1)).toBe(2);
      expect(textOf(renderer.toJSON())).toContain('80%');
    } finally {
      globalThis.setInterval = real;
    }
  });
});

describe('a read that failed on a line that then came back', () => {
  /** A page whose reads fail while `down`, with its clock and its computer's link in the test's hand; its own timer never runs. */
  const open = async (startsDown: boolean) => {
    const at = { clock: NOW, reads: 0, down: startsDown };
    let link: (online: boolean) => void = () => undefined;
    const now = () => new Date(at.clock);
    const request = async () => {
      at.reads += 1;
      if (at.down) throw new Error('down');
      return list(claude('ada', 20, {}, at.clock));
    };
    const checkLogin = async () => Promise.reject(new Error('no check here'));
    function Page() {
      const [online, setOnline] = useState(true);
      link = setOnline;
      const place: ViewPlace = {
        daemon: 'daemon-a',
        machine: 'laptop',
        online,
        authority: () => ({ kind: 'open' }),
        authorityOf: () => ({ kind: 'open' }),
        press: run => run(),
      };
      return (
        <WithViewPlace place={place}>
          <StatusSection checkLogin={checkLogin} connection={connection} now={now} request={request} timeZone="UTC" />
        </WithViewPlace>
      );
    }
    const renderer = render(<Page />);
    renderers.push(renderer);
    await settle();
    const then = async (happens: () => void) => {
      await runAsync(async () => {
        happens();
        await Promise.resolve();
      });
      await settle();
      return at.reads;
    };
    return {
      at,
      text: () => textOf(renderer.toJSON()),
      link: async (online: boolean) => await then(() => link(online)),
      showTab: async () => await then(() => void document.dispatchEvent(new Event('visibilitychange'))),
    };
  };

  it('is made again at once when the tab is shown again, not a minute later', async () => {
    const page = await open(false);
    page.at.clock += 10 * 60_000;
    page.at.down = true;
    expect(await page.showTab()).toBe(2);
    page.at.clock += 20_000;
    page.at.down = false;
    expect(await page.showTab()).toBe(3);
    expect(page.text()).toContain('Read just now');
  });

  it('so is the first read of the page', async () => {
    const page = await open(true);
    expect(page.at.reads).toBe(1);
    expect(page.text()).toContain('Could not read your logins');
    page.at.clock += 20_000;
    page.at.down = false;
    expect(await page.showTab()).toBe(2);
    expect(page.text()).toContain('80%');
  });

  it('the moment the computer is back the list is there, and a line that is still down is not asked in a circle', async () => {
    const page = await open(true);
    page.at.clock += 1_000;
    await page.link(false);
    page.at.clock += 1_000;
    // Two askers hear that the computer is back: the page's event feed and its own look at how old the list is.
    expect(await page.link(true)).toBeLessThanOrEqual(3);
    expect(page.text()).toContain('Could not read your logins');
    page.at.clock += 1_000;
    await page.link(false);
    page.at.clock += 1_000;
    page.at.down = false;
    await page.link(true);
    expect(page.text()).toContain('80%');
  });
});

describe('Status in the menu', () => {
  it('is its own entry, just before Insights, and Insights keeps its address', () => {
    const status = manifest.ui.screens.find(entry => entry.id === 'status');
    const insights = manifest.ui.screens.find(entry => entry.id === 'insights');
    expect(status).toMatchObject({ path: 'status', nav: { label: 'Status', icon: 'gauge' } });
    expect(insights).toMatchObject({ path: 'insights', nav: { label: 'Insights' } });
    expect(status?.nav?.order).toBeLessThan(insights?.nav?.order ?? 0);
  });
});
