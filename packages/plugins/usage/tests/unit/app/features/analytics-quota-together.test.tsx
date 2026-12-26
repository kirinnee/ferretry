import type { Instant } from '@ferretry/std';
import { afterEach, describe, expect, it } from 'bun:test';
import { render, runAsync } from '@ferretry/app/testing';
import { LoginListSchema, type LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import { QuotaTogetherSection } from '../../../../app/features/analytics/analytics-quota-together.tsx';
import type { AnalyticsMachine } from '../../../../app/features/analytics/analytics-fanout.ts';
import { daemonConnection } from '../support/shell.ts';

/** Invented computers and logins only. */
const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const DAY = 86_400_000;
const alpha: AnalyticsMachine = {
  connection: daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'a' }),
  name: 'Studio box',
};
const beta: AnalyticsMachine = {
  connection: daemonConnection({ daemonId: 'daemon-b', baseUrl: 'https://b.example.test', deviceId: 'b' }),
  name: 'Loft box',
};

const claude = (id: string, used: number): LoginView =>
  sampleLogin(id, {
    store: 'ferretry',
    label: id,
    usage: { fiveHour: {}, weekly: { usedPercent: used, resetsAt: new Date(NOW + DAY).toISOString() as Instant } },
  });
const list = (...logins: LoginView[]) => LoginListSchema.parse({ format: 1, machine: 'x', logins });

const renderers: ReactTestRenderer[] = [];
afterEach(() => {
  act(() => {
    for (const renderer of renderers) renderer.unmount();
  });
  renderers.length = 0;
});
const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (node !== null && typeof node === 'object' && 'children' in node)
    return textOf((node as { children: unknown }).children);
  return '';
};
const mount = async (
  machines: readonly AnalyticsMachine[],
  request: Parameters<typeof QuotaTogetherSection>[0]['request'],
) => {
  const renderer = render(
    <QuotaTogetherSection machines={machines} now={() => new Date(NOW)} request={request} timeZone="UTC" />,
  );
  renderers.push(renderer);
  for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
  return textOf(renderer.toJSON());
};

describe('Insights: what is left, all logins together', () => {
  it('draws one computer without naming it', async () => {
    const text = await mount([alpha], async () => list(claude('ada', 60)));
    expect(text).toContain('Claude');
    expect(text).toContain('40%');
    expect(text).not.toContain('Studio box');
  });

  it('draws one block per computer with its name, and never adds across computers', async () => {
    const text = await mount([alpha, beta], async connection =>
      connection.daemonId === 'daemon-a' ? list(claude('ada', 60)) : list(claude('bea', 20)),
    );
    expect(text).toContain('Studio box');
    expect(text).toContain('Loft box');
    expect(text).toContain('40%');
    expect(text).toContain('80%');
    expect(text).not.toContain('60% left');
  });

  it('says a computer that does not answer in its own block while the other stands', async () => {
    const text = await mount([alpha, beta], async connection => {
      if (connection.daemonId === 'daemon-b') throw new Error('down');
      return list(claude('ada', 60));
    });
    expect(text).toContain('40%');
    expect(text).toContain('Loft box: Could not read your logins just now.');
  });

  it('says the week under a row that does not show it: a login held by its limit, and one whose five hours are tighter', async () => {
    const held = claude('ada', 13);
    held.budget = { timeZone: 'UTC', timeZoneSet: true, level: 'over_hard', unpriced: 0, measured: true } as never;
    const tight = sampleLogin('bea', {
      store: 'ferretry',
      label: 'bea',
      usage: {
        fiveHour: { usedPercent: 92, resetsAt: new Date(NOW + 100 * 60_000).toISOString() as Instant },
        weekly: { usedPercent: 59, resetsAt: new Date(NOW + DAY).toISOString() as Instant },
      },
    });
    const text = await mount([alpha], async () => list(held, tight));
    expect(text).toContain('Paused by your limit, counted');
    expect(text).toContain('week 87% left');
    expect(text).toContain('5 h, refills in 1 h 40 min · week 41% left');
  });

  it('says so calmly when no login has a week measured: one Claude and one Codex of the computer own', async () => {
    const codex = sampleLogin('desk', { store: 'host', harness: 'codex', harnesses: ['codex'] });
    const text = await mount([alpha], async () => list(sampleLogin('main', { store: 'host' }), codex));
    expect(text.split('Not known yet').length - 1).toBe(2);
    for (const loud of ['%', '0 of', 'No usage data', 'No login of this kind', 'Every login counts']) {
      expect(text).not.toContain(loud);
    }
    const measured = await mount([alpha], async () => list(claude('main', 64)));
    expect(measured).toContain('36%');
  });

  it('says it is reading before the first answer', async () => {
    const renderer = render(
      <QuotaTogetherSection
        machines={[alpha]}
        now={() => new Date(NOW)}
        request={() => new Promise(() => undefined)}
      />,
    );
    renderers.push(renderer);
    expect(textOf(renderer.toJSON())).toContain('Reading your logins…');
  });
});

describe('Insights: Check now under a kind with no number (NOON round)', () => {
  const none = (id: string): LoginView =>
    sampleLogin(id, { store: 'ferretry', label: id, usage: { fiveHour: {}, weekly: {} } });

  const press = async (renderer: ReactTestRenderer, kind: string, at = 0) => {
    const buttons = renderer.root.findAll(node => node.type === 'button' && node.props['data-check-kind'] === kind);
    await runAsync(async () => {
      buttons[at]?.props.onClick();
      await Promise.resolve();
    });
    for (let i = 0; i < 6; i += 1) await runAsync(async () => await Promise.resolve());
  };

  it('calls no check on opening, offers a button per computer, and a press reads only that computer', async () => {
    const reads: string[] = [];
    const checks: string[] = [];
    const answered = new Set<string>();
    const request = async (connection: { daemonId: string }) => {
      reads.push(connection.daemonId);
      return answered.has(connection.daemonId) ? list(claude('ada', 60)) : list(none('ada'));
    };
    const renderer = render(
      <QuotaTogetherSection
        checkLogin={async (connection, loginId) => {
          checks.push(`${connection.daemonId}:${loginId}`);
          answered.add(connection.daemonId);
          return claude(loginId, 60);
        }}
        machines={[alpha, beta]}
        now={() => new Date(NOW)}
        request={request}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    expect(checks).toEqual([]);
    expect(
      renderer.root.findAll(node => node.type === 'button' && node.props['data-check-kind'] === 'claude'),
    ).toHaveLength(2);
    const readsBefore = reads.length;
    await press(renderer, 'claude', 1);
    // Only the second computer (Loft box) was checked and read again.
    expect(checks).toEqual(['daemon-b:ada']);
    expect(reads.slice(readsBefore)).toEqual(['daemon-b']);
    const text = textOf(renderer.toJSON());
    expect(text).toContain('40%');
    expect(
      renderer.root.findAll(node => node.type === 'button' && node.props['data-check-kind'] === 'claude'),
    ).toHaveLength(1);
  });

  it('says why no number came, with a link to Logins on that computer', async () => {
    const renderer = render(
      <QuotaTogetherSection
        checkLogin={async (_connection, loginId) => none(loginId)}
        machines={[alpha]}
        now={() => new Date(NOW)}
        request={async () => list(none('ada'))}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    await press(renderer, 'claude');
    const said = renderer.root.findAll(node => node.props['data-check-said'] === 'claude');
    expect(said.length).toBeGreaterThan(0);
    expect(textOf(renderer.toJSON())).toContain('No number came. Try again later, or sign in again in Logins.');
    const link = renderer.root.findAll(node => node.type === 'a');
    expect(link.some(node => String(node.props.href).includes('/d/daemon-a/settings/logins'))).toBe(true);
  });

  it('a login of the kind signed out: "Sign in" to THAT login, and the answer to a press does not send to Logins again', async () => {
    const atlas = sampleLogin('atlas', {
      store: 'ferretry',
      label: 'atlas',
      usage: { fiveHour: {}, weekly: {} },
      status: {
        word: 'needs_sign_in',
        label: 'Needs sign-in',
        reason: 'not_signed_in',
        explanation: 'x',
        lastCheckInconclusive: false,
      },
    });
    const renderer = render(
      <QuotaTogetherSection
        checkLogin={async (_connection, loginId) => none(loginId)}
        machines={[alpha]}
        now={() => new Date(NOW)}
        request={async () => list(none('ember'), atlas)}
        timeZone="UTC"
      />,
    );
    renderers.push(renderer);
    for (let i = 0; i < 4; i += 1) await runAsync(async () => await Promise.resolve());
    const signIn = renderer.root.findAll(node => node.type === 'a' && textOf(node.children) === 'Sign in');
    expect(signIn).toHaveLength(1);
    expect(signIn[0]?.props.href).toBe('/d/daemon-a/settings/logins/logins#machines/daemon-a/sign-ins/atlas');
    expect(textOf(renderer.toJSON())).toContain('atlas: signed out');
    expect(textOf(renderer.toJSON())).not.toContain('No login of this kind');
    await press(renderer, 'claude');
    const text = textOf(renderer.toJSON());
    expect(text).toContain('No number came. Try again later.');
    expect(text).not.toContain('sign in again in Logins');
    const said = renderer.root.findAll(node => node.props['data-check-said'] === 'claude');
    expect(said.flatMap(node => node.findAll(inner => inner.type === 'a'))).toHaveLength(0);
  });

  it('offers no button where the page was given no way to check', async () => {
    const text = await mount([alpha], async () => list(none('ada')));
    expect(text).toContain('Not known yet. Check now in Logins reads it.');
    expect(text).not.toContain('Checking…');
  });
});
