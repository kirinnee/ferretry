import { describe, expect, it } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import { QuotaReadout } from '../../../app/features/quota-readout.tsx';
import { attentionRank, chipNames, fitCount, loginGlance, quotaOf } from '../../../app/lib/login-glance.ts';
import { QUOTA_KEY_REFUSED_NOTE } from '../../../contract/index.ts';
import { login, loginList } from '../cli/fakes.ts';
import { interact, mount } from '../support/dom.ts';
import { scripted } from './support/client.ts';

const NOW = Date.parse('2026-11-01T10:00:00.000Z');
const word = (word: string, extra: Record<string, unknown> = {}) =>
  login({
    id: word.replaceAll('_', '-'),
    status: { word, label: word, reason: 'access_current', explanation: 'x', lastCheckInconclusive: false },
    ...extra,
  });
const used = (fiveHour: number | undefined, weekly?: number, extra: Record<string, unknown> = {}) =>
  login({
    usage: {
      fiveHour: fiveHour === undefined ? {} : { usedPercent: fiveHour },
      weekly: weekly === undefined ? {} : { usedPercent: weekly },
    },
    ...extra,
  });

const settle = async (): Promise<void> => {
  await interact(() => new Promise(resolve => setTimeout(resolve, 20)));
};

describe('loginGlance: one plain thing per login', () => {
  it('says percent LEFT, for the tighter window', () => {
    expect(loginGlance(used(38), NOW)).toMatchObject({ text: '62% left in 5 h', tone: 'ok' });
    expect(loginGlance(used(10, 40), NOW)).toMatchObject({ text: '60% left this week', tone: 'ok' });
    expect(loginGlance(used(80), NOW)).toMatchObject({ tone: 'warn' });
    expect(loginGlance(used(95), NOW)).toMatchObject({ text: '5% left in 5 h', tone: 'err' });
  });

  it('puts both windows and the time to reset in the detail, never in the chip', () => {
    const glance = loginGlance(
      used(12, 80, {
        usage: { fiveHour: { usedPercent: 12, resetsAt: '2026-11-01T11:30:00.000Z' }, weekly: { usedPercent: 80 } },
      }),
      NOW,
    );
    expect(glance.text).toBe('20% left this week');
    expect(glance.detail).toContain('5-hour window: 88% left, resets in 1h 30m');
    expect(glance.detail).toContain('Weekly window: 20% left');
  });

  it('says "needs sign-in" for an auth problem, not a quota word', () => {
    expect(loginGlance(word('needs_sign_in'), NOW)).toMatchObject({ text: 'needs sign-in', tone: 'err' });
  });

  it('says "key refused" when the provider said no to the stored key', () => {
    const provider = { source: 'zai', via: 'unknown', windows: [], exhausted: false, unverified: false };
    const refused = login({
      store: 'environment',
      usage: {
        fiveHour: {},
        weekly: {},
        provider: { ...provider, note: QUOTA_KEY_REFUSED_NOTE, at: '2026-11-01T09:59:00.000Z' },
      },
    });
    expect(loginGlance(refused, NOW)).toEqual({
      text: 'key refused',
      tone: 'err',
      detail: 'The provider refused its key. Change it under Settings › Logins.',
    });
    // Not allowed to read usage is not a refused key; nor is what an older daemon said for a 401 and a 403 alike.
    for (const note of [
      'The provider did not let this login read its usage.',
      'The provider refused this login’s key, so its quota could not be read.',
    ]) {
      const notSure = login({
        store: 'environment',
        usage: { fiveHour: {}, weekly: {}, provider: { ...provider, note, at: '2026-11-01T09:59:00.000Z' } },
      });
      expect(loginGlance(notSure, NOW)).toMatchObject({ text: 'no usage data', tone: 'quiet' });
    }
  });

  it('says "no usage data" for unknown, never 100% left, and never calls an unchecked login ready', () => {
    expect(loginGlance(used(undefined), NOW)).toMatchObject({ text: 'no usage data', tone: 'quiet' });
    expect(loginGlance(word('checking'), NOW).text).toBe('checking…');
    expect(loginGlance(word('refresh_due'), NOW).text).toBe('refresh due');
  });

  it('marks AT LIMIT even with no percentages, and shows money for a credit-billed login', () => {
    const provider = (extra: Record<string, unknown>) => ({
      source: 'x',
      via: 'endpoint',
      windows: [],
      unverified: false,
      at: '2026-11-01T10:00:00.000Z',
      ...extra,
    });
    const limit = login({ usage: { fiveHour: {}, weekly: {}, provider: provider({ exhausted: true }) } });
    expect(loginGlance(limit, NOW)).toMatchObject({ text: 'at limit', tone: 'err' });
    const money = login({
      usage: { fiveHour: {}, weekly: {}, provider: provider({ balance: { amount: 102.87, currency: 'USD' } }) },
    });
    expect(loginGlance(money, NOW)).toMatchObject({ text: '$102.87 left', tone: 'quiet' });
  });
});

describe('quotaOf', () => {
  it('leaves out what nobody measured, so an unmeasured login is unknown rather than zero', () => {
    expect(quotaOf(word('ready', { usage: { fiveHour: {}, weekly: {} } }))).toBeNull();
    expect(quotaOf(word('ready'))).toMatchObject({ fiveHourPercent: 12 });
    expect(quotaOf(word('needs_sign_in'))).toEqual({ authOk: false });
  });

  it('takes a provider’s windows, its balance and an exhausted flag', () => {
    const provider = {
      source: 'zai-coding-plan',
      via: 'endpoint',
      windows: [{ label: '5h', usedPercent: 100 }],
      balance: { amount: 3, currency: 'USD' },
      exhausted: true,
      unverified: false,
      at: '2026-11-01T10:00:00.000Z',
    };
    expect(quotaOf(word('ready', { usage: { fiveHour: {}, weekly: {}, provider } }))).toMatchObject({
      fiveHourPercent: 100,
      atLimit: true,
      balance: { amount: 3, currency: 'USD' },
    });
  });
});

describe('chipNames', () => {
  it('names a login by its own label, else its harness or provider, and never by its email', () => {
    const names = chipNames([
      login({ email: 'kirinnee97@gmail.com' }),
      login({ label: 'studio', email: 'a@b.c' }),
      login({ store: 'environment', environment: { preset: { label: 'DeepSeek' } } }),
      login({ store: 'host', email: undefined }),
      login({ store: 'environment', label: 'work key', environment: { preset: { label: 'DeepSeek' } } }),
    ]);
    expect(names).toEqual(['Claude', 'Claude · studio', 'DeepSeek', 'Claude 2', 'work key']);
    expect(names.join(' ')).not.toContain('@');
  });
});

describe('fitCount and attentionRank', () => {
  it('shows every chip when they fit, and keeps room for "+N" when they do not', () => {
    expect(fitCount([100, 100, 100], 400, 6, 44)).toBe(3);
    expect(fitCount([100, 100, 100], 300, 6, 44)).toBe(2);
    expect(fitCount([100, 100, 100], 120, 6, 44)).toBe(1);
    expect(fitCount([100, 100, 100], 0, 6, 44)).toBe(3);
  });

  it('puts what needs the person first', () => {
    expect(attentionRank('err')).toBeLessThan(attentionRank('warn'));
    expect(attentionRank('warn')).toBeLessThan(attentionRank('ok'));
    expect(attentionRank('ok')).toBeLessThan(attentionRank('quiet'));
  });
});

describe('the status-area strip', () => {
  it('draws one chip per login, the ones that need you first, with one plain thing each', async () => {
    const client = scripted({
      'GET /v1/logins': loginList(
        word('checking'),
        word('refresh_due'),
        word('needs_sign_in'),
        login({ id: 'ok', usage: { fiveHour: { usedPercent: 38 }, weekly: {} } }),
      ),
    });
    const view = await mount(<QuotaReadout client={client} now={NOW} />);
    await settle();
    const root = view.container;
    const chips = [...root.querySelectorAll('[data-quota-login]')].map(chip => chip.getAttribute('data-quota-login'));
    expect(chips[0]).toBe('needs-sign-in');
    expect(root.querySelector('[data-quota-login="checking"]')?.textContent).toContain('checking');
    expect(root.querySelector('[data-quota-login="refresh-due"]')?.textContent).toContain('refresh due');
    expect(root.querySelector('[data-quota-login="needs-sign-in"]')?.textContent).toContain('needs sign-in');
    expect(root.querySelector('[data-quota-login="ok"]')?.textContent).toContain('62% left in 5 h');
    // The old script is gone.
    expect(root.textContent).not.toContain('quota');
    expect(root.textContent).not.toContain('@');
    await view.unmount();
  });

  it('says "needs a key" for a login that is a key, on the chip and in its link', async () => {
    const glm = { ...word('needs_sign_in'), store: 'environment' as const };
    expect(loginGlance(glm, NOW)).toMatchObject({ text: 'needs a key', tone: 'err' });
    expect(loginGlance(glm, NOW).detail).toContain('Add its key');
    const client = scripted({ 'GET /v1/logins': loginList(glm) });
    noteClientDaemon(client, 'alpha');
    const view = await mount(<QuotaReadout client={client} now={NOW} />);
    await settle();
    expect(view.container.querySelector('a[data-quota-sign-in]')?.getAttribute('aria-label')).toContain('needs a key');
    await view.unmount();
  });

  it('makes the needs-sign-in chip a link to Settings › Logins, with a name that says what to do', async () => {
    const client = scripted({
      'GET /v1/logins': loginList(
        word('needs_sign_in'),
        login({ id: 'ok', usage: { fiveHour: { usedPercent: 38 }, weekly: {} } }),
      ),
    });
    noteClientDaemon(client, 'alpha');
    const view = await mount(<QuotaReadout client={client} now={NOW} />);
    await settle();
    const links = view.container.querySelectorAll('a[data-quota-sign-in]');
    expect(links).toHaveLength(1);
    const link = links[0] as HTMLAnchorElement;
    expect(link.getAttribute('href')).toEndWith('/settings/logins/logins');
    expect(link.getAttribute('href')).toContain('alpha');
    expect(link.getAttribute('aria-label')).toContain('needs sign-in');
    expect(link.getAttribute('aria-label')).toContain('open Logins to sign in');
    expect(link.closest('[data-quota-login="needs-sign-in"]')).not.toBeNull();
    // A login that is fine stays a plain chip.
    expect(view.container.querySelector('[data-quota-login="ok"] a')).toBeNull();
    await view.unmount();
  });

  it('says there are no logins, and draws nothing until the list is read', async () => {
    const empty = await mount(<QuotaReadout client={scripted({ 'GET /v1/logins': loginList() })} />);
    await settle();
    expect(empty.container.textContent).toBe('No logins');
    await empty.unmount();
    const failing = await mount(<QuotaReadout client={scripted({})} />);
    expect(failing.container.textContent).toBe('');
    await failing.unmount();
  });
});
