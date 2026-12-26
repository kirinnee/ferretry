import type { Instant } from '@ferretry/std';
import { afterEach, describe, expect, it } from 'bun:test';
import { render, runAsync } from '@ferretry/app/testing';
import { type LoginList, LoginListSchema, type LoginView } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { act, type ReactTestRenderer } from 'react-test-renderer';
import manifest from '../../../../manifest.ts';
import { StatusSection, type StatusSectionProps } from '../../../../app/features/status/status-section.tsx';
import { daemonConnection } from '../support/shell.ts';

/** Invented computers and logins only. */
const NOW = Date.parse('2026-11-01T18:00:00.000Z');
const DAY = 86_400_000;
const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'https://a.example.test', deviceId: 'a' });

const claude = (id: string, used: number, extra: Partial<LoginView> = {}): LoginView =>
  sampleLogin(id, {
    store: 'ferretry',
    label: id,
    usage: { fiveHour: {}, weekly: { usedPercent: used, resetsAt: new Date(NOW + DAY).toISOString() as Instant } },
    ...extra,
  });
const list = (...logins: LoginView[]): LoginList => ({ format: 1, machine: 'x', logins }) as LoginList;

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

  it('draws the one total, a bar for each plan and a row for each login, named by its email', async () => {
    const text = await mount(async () =>
      list(
        claude('ada', 60, { email: 'ada@studio.example' }),
        // the wire refuses a harness Logins has no behaviour for, so this row skips the schema
        { ...sampleLogin('agy', { store: 'host' }), harness: 'antigravity', harnesses: ['antigravity'] } as never,
      ),
    );
    expect(text).toContain('40%');
    expect(text).toContain('By plan');
    expect(text).toContain('ada@studio.example');
    expect(text).toContain('Antigravity');
    expect(text).toContain('does not tell us');
    expect(text).toContain('Not counted: 1 do not tell us');
  });

  it('names a login by its short name where the daemon sent no email', async () => {
    const text = await mount(async () => list(claude('ada', 60)));
    expect(text).toContain('Claude · ada');
    expect(text).not.toContain('@');
  });

  it('says what refills next over every login', async () => {
    const text = await mount(async () => list(claude('ada', 60)));
    expect(text).toContain('Next: +60 % at');
  });

  it('draws no "Check now" when nothing is waiting to be read, and one when something is', async () => {
    const none = await mount(async () => list(claude('ada', 60)));
    expect(none).not.toContain('Check now');
    const waiting = await mount(async () => list(sampleLogin('main', { store: 'ferretry', label: 'main' })));
    expect(waiting).toContain('Check now');
    expect(waiting).toContain('Not known yet');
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
