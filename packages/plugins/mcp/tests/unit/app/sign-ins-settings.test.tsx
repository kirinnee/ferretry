import { afterEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { Mounted } from '@ferretry/app/testing';
import type { McpOAuthConnection } from '../../../contract/index.ts';
import { McpSignInsSettings } from '../../../app/views/sign-ins-settings.tsx';
import { clockTime } from '../../../app/lib/sign-ins-list-model.ts';
import {
  type Answers,
  type Call,
  CALLBACK,
  completion,
  fakeChannels,
  mcpConnection,
  mcpFlow,
  NOW,
  refreshed,
  scriptedClient,
} from './mcp-fixtures.ts';
import { click, mountSettled, settle, text } from './mcp-view-support.tsx';

const grants = (configure: boolean, configureRefusal: string) => ({
  capabilities: [{ capability: 'fleet', configure, configureRefusal }],
});
const GRANTS_OPEN = grants(true, 'granted');

const LIST = 'GET /v1/mcp/auth';
const REFRESH = 'POST /v1/mcp/auth/:component/refresh';
const START = 'POST /v1/mcp/auth/:component';
const FINISH = 'POST /v1/mcp/auth/flows/:flowId';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const at = (minutes: number): string => new Date(NOW + minutes * 60_000).toISOString();

/** The five rows the design page shows: signed in and renewing, needs a person, expires, self-renewing and failed. */
const DESIGN: readonly McpOAuthConnection[] = [
  mcpConnection({ component: 'mobbin', expiresAt: at(41) }),
  mcpConnection({
    component: 'grafana..a1b2c3d4e5f6',
    state: 'needs-sign-in',
    renewable: false,
    signedInAt: undefined,
    expiresAt: undefined,
    origin: { kind: 'repo', name: 'infra' },
    secrets: [],
  }),
  mcpConnection({ component: 'aws', renewable: false, expiresAt: at(130) }),
  mcpConnection({
    component: 'github',
    state: 'needs-sign-in',
    renewable: false,
    lastRenewError: 'refused',
  }),
];

const open = async (answers: Answers, props: { origin?: string } = {}) => {
  const calls: Call[] = [];
  const channels = fakeChannels();
  answers['GET /v1/grants'] ??= GRANTS_OPEN;
  mounted = await mountSettled(
    <McpSignInsSettings
      client={scriptedClient(answers, calls)}
      origin={props.origin ?? 'https://ferretry.pages.dev'}
      channel={channels.factory}
      now={() => NOW}
    />,
  );
  return { root: mounted.container, calls, channels: channels.opened };
};

const row = (root: ParentNode, name: string): HTMLElement => {
  const found = root.querySelector<HTMLElement>(`[data-sign-in-row="${name}"]`);
  if (found === null) throw new Error(`no row for ${name}`);
  return found;
};

describe('Settings › Sign-ins — the list', () => {
  it('draws one row per sign-in with its origin and state, the ones that need you first', async () => {
    const { root } = await open({ [LIST]: { connections: DESIGN } });
    const names = [...root.querySelectorAll('[data-sign-in-row]')].map(entry => entry.getAttribute('data-sign-in-row'));
    expect(names).toEqual(['github', 'grafana', 'aws', 'mobbin']);
    expect(text(row(root, 'mobbin'), '[data-sign-in-status]')).toBe('Signed in');
    expect(text(row(root, 'mobbin'), '[data-sign-in-detail]')).toBe('renews in 41 min');
    expect(text(row(root, 'mobbin'), '[data-sign-in-origin]')).toBe('global');
    expect(text(row(root, 'grafana'), '[data-sign-in-origin]')).toBe('repo: infra');
    expect(text(row(root, 'grafana'), '[data-sign-in-status]')).toBe('Needs sign-in');
    expect(row(root, 'grafana').querySelector('[data-sign-in-detail]')).toBeNull();
    expect(text(row(root, 'aws'), '[data-sign-in-detail]')).toBe(`expires ${clockTime(at(130), NOW)}`);
    expect(text(row(root, 'github'), '[data-sign-in-status]')).toBe('Renew failed');
    expect(text(row(root, 'github'), '[data-sign-in-detail]')).toBe('refused');
    expect(row(root, 'github').getAttribute('data-sign-in-tone')).toBe('warn');
    expect(row(root, 'mobbin').getAttribute('data-sign-in-kind')).toBe('mcp');
  });

  it('turns Refresh off, and says why, where there is nothing to renew', async () => {
    const { root } = await open({ [LIST]: { connections: DESIGN } });
    const refresh = row(root, 'grafana').querySelector<HTMLButtonElement>('[data-sign-in-refresh]');
    expect(refresh?.disabled).toBe(true);
    expect(row(root, 'grafana').textContent).toContain('Sign in first: there is nothing to renew.');
    expect(row(root, 'aws').querySelector<HTMLButtonElement>('[data-sign-in-refresh]')?.disabled).toBe(true);
    expect(row(root, 'mobbin').querySelector<HTMLButtonElement>('[data-sign-in-refresh]')?.disabled).toBe(false);
    expect(text(row(root, 'grafana'), '[data-sign-in-start]')).toBe('Sign in');
    expect(text(row(root, 'mobbin'), '[data-sign-in-start]')).toBe('Sign in again');
  });

  it('says so when nothing on this machine signs in', async () => {
    const { root } = await open({ [LIST]: { connections: [] } });
    expect(root.querySelector('[data-sign-ins-list]')).toBeNull();
    expect(root.textContent).toContain('No server on this machine signs in.');
  });

  it('shows why the list could not be read and reads it again on Try again', async () => {
    const answers: Answers = { [LIST]: new DaemonCallError(500, 'broken', 'The machine is asleep.') };
    const { root } = await open(answers);
    expect(text(root, '[data-sign-ins-failed]')).toContain('Couldn’t read the sign-ins.');
    expect(text(root, '[data-sign-ins-failed]')).toContain('The machine is asleep.');
    answers[LIST] = { connections: DESIGN };
    await click(root, '[data-sign-ins-retry]');
    expect(root.querySelector('[data-sign-ins-failed]')).toBeNull();
    expect(root.querySelectorAll('[data-sign-in-row]').length).toBe(4);
  });
});

describe('Settings › Sign-ins — Refresh', () => {
  it('renews one sign-in with no browser, says so, and reads the list again', async () => {
    const answers: Answers = {
      [LIST]: { connections: DESIGN },
      [REFRESH]: refreshed(mcpConnection({ component: 'mobbin', expiresAt: at(59) })),
    };
    const { root, calls } = await open(answers);
    answers[LIST] = { connections: [mcpConnection({ component: 'mobbin', expiresAt: at(59) })] };
    await click(row(root, 'mobbin'), '[data-sign-in-refresh]');
    expect(calls.find(call => call.route === REFRESH)?.params).toEqual({ component: 'mobbin' });
    expect(calls.some(call => call.route === START)).toBe(false);
    expect(text(row(root, 'mobbin'), '[data-sign-in-said]')).toBe('Renewed just now.');
    expect(text(row(root, 'mobbin'), '[data-sign-in-detail]')).toBe('renews in 59 min');
  });

  it('does not say it renewed when the daemon says the renewal was skipped or failed with no reason', async () => {
    const answers: Answers = {
      [LIST]: { connections: [mcpConnection({ component: 'mobbin' })] },
      [REFRESH]: refreshed(mcpConnection({ component: 'mobbin' }), 'skipped'),
    };
    const { root } = await open(answers);
    await click(row(root, 'mobbin'), '[data-sign-in-refresh]');
    expect(row(root, 'mobbin').querySelector('[data-sign-in-said]')).toBeNull();
    expect(text(row(root, 'mobbin'), '[data-sign-in-refusal]')).toBe(
      'Nothing was renewed: this sign-in changed or ended while it ran.',
    );
    answers[REFRESH] = refreshed(mcpConnection({ component: 'mobbin' }), 'failed');
    await click(row(root, 'mobbin'), '[data-sign-in-refresh]');
    expect(row(root, 'mobbin').querySelector('[data-sign-in-said]')).toBeNull();
    expect(text(row(root, 'mobbin'), '[data-sign-in-refusal]')).toBe(
      'Couldn’t renew just now. Try again, or sign in again.',
    );
  });

  it('says nothing is renewed when the renewal failed, and lets the row say why', async () => {
    const answers: Answers = {
      [LIST]: { connections: [mcpConnection({ component: 'mobbin' })] },
      [REFRESH]: refreshed(mcpConnection({ component: 'mobbin', lastRenewError: 'no answer' }), 'failed'),
    };
    const { root } = await open(answers);
    answers[LIST] = { connections: [mcpConnection({ component: 'mobbin', lastRenewError: 'no answer' })] };
    await click(row(root, 'mobbin'), '[data-sign-in-refresh]');
    expect(row(root, 'mobbin').querySelector('[data-sign-in-said]')).toBeNull();
    expect(row(root, 'mobbin').querySelector('[data-sign-in-refusal]')).toBeNull();
    expect(text(row(root, 'mobbin'), '[data-sign-in-status]')).toBe('Renew failed');
    expect(text(row(root, 'mobbin'), '[data-sign-in-detail]')).toBe('no answer');
  });

  it('shows the machine’s sentence when it refuses', async () => {
    const { root } = await open({
      [LIST]: { connections: [mcpConnection({ component: 'mobbin' })] },
      [REFRESH]: new DaemonCallError(409, 'mcp_auth_cannot_refresh', 'mobbin has to be signed in again first.'),
    });
    await click(row(root, 'mobbin'), '[data-sign-in-refresh]');
    expect(text(row(root, 'mobbin'), '[data-sign-in-refusal]')).toBe('mobbin has to be signed in again first.');
  });
});

describe('Settings › Sign-ins — Sign in', () => {
  it('opens the sign-in sheet on this device, finishes it, and reads the list again', async () => {
    const answers: Answers = {
      [LIST]: { connections: DESIGN },
      [START]: mcpFlow({ component: 'grafana..a1b2c3d4e5f6' }),
      [FINISH]: completion(),
    };
    const { root, calls, channels } = await open(answers);
    await click(row(root, 'grafana'), '[data-sign-in-start]');
    expect(calls.find(call => call.route === START)).toMatchObject({
      params: { component: 'grafana..a1b2c3d4e5f6' },
      body: { redirectUri: 'https://ferretry.pages.dev/oauth/mcp-callback' },
    });
    expect(document.body.querySelector('[data-mcp-sign-in="waiting"]')).not.toBeNull();

    answers[LIST] = { connections: [mcpConnection({ component: 'grafana..a1b2c3d4e5f6' })] };
    channels[0]?.deliver({ type: 'callback', id: 'hand-over', href: CALLBACK });
    await settle();
    expect(calls.filter(call => call.route === LIST).length).toBeGreaterThan(1);
    await click(document.body, '[data-mcp-sign-in-done]');
    expect(document.body.querySelector('[data-mcp-sign-in]')).toBeNull();
  });

  it('shows the machine’s sentence when a sign-in cannot start, and offers no sheet', async () => {
    const { root } = await open({
      [LIST]: { connections: DESIGN },
      [START]: new DaemonCallError(409, 'mcp_auth_discovery', 'github does not say how to sign in.'),
    });
    await click(row(root, 'github'), '[data-sign-in-start]');
    expect(text(row(root, 'github'), '[data-sign-in-refusal]')).toBe('github does not say how to sign in.');
    expect(document.body.querySelector('[data-mcp-sign-in]')).toBeNull();
  });
});

describe('Settings › Sign-ins — what this device may do', () => {
  it('turns both buttons off and says why when the fleet may not be changed from this device', async () => {
    const { root } = await open({
      [LIST]: { connections: DESIGN },
      'GET /v1/grants': grants(false, 'not-granted'),
    });
    expect(root.querySelector('[data-sign-ins-refused]')).not.toBeNull();
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-sign-in-refresh], [data-sign-in-start]'))
      expect(button.disabled).toBe(true);
  });

  it('says the passkey will be asked for when this device has to confirm', async () => {
    const { root } = await open({
      [LIST]: { connections: DESIGN },
      'GET /v1/grants': grants(false, 'step-up-required'),
    });
    expect(text(root, '[data-sign-ins-step-up]')).toContain('will ask you to confirm with your passkey');
    expect(row(root, 'mobbin').querySelector<HTMLButtonElement>('[data-sign-in-refresh]')?.disabled).toBe(false);
  });
});
