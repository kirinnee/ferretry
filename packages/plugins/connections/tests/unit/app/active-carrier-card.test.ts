import { render, run } from '@ferretry/app/testing';
import { expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActiveCarrierCard, CARRIER_UNMEASURED } from '../../../app/features/carrier/active-carrier-card.tsx';
import { PAIR_AGAIN_AFTER_MS } from '../../../app/features/connection/connection-copy.ts';
import { chooseConnection, describeConnectionMethod, type ConnectionMethod } from '../../../app/lib/connection.ts';
const direct: ConnectionMethod = { kind: 'direct', daemonUrl: 'https://box.example' };
const relay: ConnectionMethod = { kind: 'relay', relayUrl: 'https://relay.example', operator: 'hosted' };
test('R224 an unmeasured carrier never defaults to direct', () => {
  const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice: undefined, relayAdvertised: true }));
  expect(html).toContain(CARRIER_UNMEASURED);
  expect(html).not.toContain('Connected over direct');
});
test('R8 the measured carrier names why the others were passed over', () => {
  const choice = chooseConnection([
    { method: direct, reachable: false, detail: 'offline' },
    { method: relay, reachable: true },
  ]);
  const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice, relayAdvertised: true }));
  expect(html).toContain(choice.reason);
  expect(html).toContain('Hosted · relay.example');
  expect(html).toContain('offline');
});
test('the lead line never repeats itself, and says only what the app knows about whose relay it is', () => {
  const lead = (operator: 'hosted' | 'configured' | undefined): string => {
    const method: ConnectionMethod = {
      kind: 'relay',
      relayUrl: 'https://relay.example',
      ...(operator === undefined ? {} : { operator }),
    };
    const choice = chooseConnection([{ method, reachable: true }]);
    const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice, relayAdvertised: true }));
    return (/data-connection-status="relay">(.*?)<\/p>/u.exec(html)?.[1] ?? '').replace(/<[^>]+>/gu, '');
  };
  expect(lead(undefined)).toBe('Via relay — relay.example');
  expect(lead('configured')).toBe('Via relay — Configured · relay.example');
  expect(lead('hosted')).toBe('Via relay — Hosted · relay.example');
});
test('the disclosure heading covers what the list says they cannot do', () => {
  const choice = chooseConnection([{ method: relay, reachable: true }]);
  const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice, relayAdvertised: true }));
  expect(html).toContain('What the parties on this path can and cannot see');
  expect(html).not.toContain('can see<');
});
test('R121 the direct carrier discloses only the parties actually on its path', () => {
  const html = renderToStaticMarkup(
    createElement(ActiveCarrierCard, {
      choice: chooseConnection([{ method: direct, reachable: true }]),
      relayAdvertised: true,
    }),
  );
  for (const observer of describeConnectionMethod(direct).observers) expect(html).toContain(observer);
  expect(html).not.toContain('fy_daemon_');
});
test('S-0145 one machine’s outage shows its lost-for time, attempt count, cause, carriers tried and Retry, only while it is reconnecting', () => {
  const outage = {
    kind: 'reconnecting',
    since: 1_000,
    attempt: 2,
    nextAttemptAt: null,
    failures: [{ label: 'Direct', detail: 'refused' }],
    cause: 'daemon-unreachable',
    stalled: false,
  } as const;
  const choice = chooseConnection([{ method: direct, reachable: true }]);
  const drawn = (
    health: Parameters<typeof ActiveCarrierCard>[0]['health'],
    over: Partial<Parameters<typeof ActiveCarrierCard>[0]> = {},
  ) =>
    renderToStaticMarkup(
      createElement(ActiveCarrierCard, { choice, relayAdvertised: true, health, machine: 'studio', ...over }),
    );

  const down = drawn(outage, { now: 1_000 + 125_000, onRetry: () => undefined });
  expect(down).toContain('data-connection-outage');
  expect(down).toContain('data-connection-status="reconnecting"');
  expect(down).toContain('Direct: refused');
  expect(down).toContain('Last connected over');
  // The lost-for time and the automatic attempt count, said once in one line.
  expect(down).toContain('Lost 2 minutes ago · 2 automatic attempts');
  expect(drawn({ ...outage, attempt: 1 }, { now: 1_000 + 12_000 })).toContain(
    'Lost 12 seconds ago · 1 automatic attempt<',
  );
  expect(drawn({ ...outage, attempt: 0 }, { now: 1_000 + 3_700_000 })).toContain(
    'Lost 1 hour ago · 0 automatic attempts',
  );
  // Retry now is offered only where something can retry this machine.
  expect(down).toContain('data-connection-retry');
  expect(down).toContain('Retry now');
  expect(drawn(outage, { now: 2_000 })).not.toContain('Retry now');
  expect(drawn({ kind: 'connected' })).not.toContain('data-connection-outage');
  expect(drawn({ kind: 'connected' })).not.toContain('Retry now');
  expect(drawn(undefined)).not.toContain('data-connection-outage');
});
test('R15 the card links the self-hosting runbook and offers no relay setting of its own', () => {
  const html = renderToStaticMarkup(createElement(ActiveCarrierCard, { choice: undefined, relayAdvertised: true }));
  expect(html).toContain('Running your own relay is an expert option set on the daemon, not in this app.');
  expect(html).toContain('href="https://github.com/kirinnee/ferretry/blob/main/docs/cloudflare-relay-self-hosting.md"');
  expect(html).toContain('rel="noreferrer noopener"');
  // Nothing on the card can be typed into; the one button only opens its details, and the runbook link is the only way to the topic.
  expect(html).not.toContain('<input');
  expect(html.match(/<button/gu)).toHaveLength(1);
  expect(html).toContain('data-connection-details-toggle');
  expect(html.match(/<a /gu)).toHaveLength(1);
});

test('C-80b a relay-only outage offers Pair again at ten minutes and not at nine, and never claims a replacement', () => {
  const outage = {
    kind: 'reconnecting',
    since: 1_000,
    attempt: 60,
    nextAttemptAt: null,
    failures: [{ label: 'Hosted relay', detail: 'the machine is not connected to it (4404)' }],
    cause: 'daemon-unreachable',
    stalled: true,
  } as const;
  const choice = chooseConnection([{ method: relay, reachable: true }]);
  const drawn = (now: number, onPairAgain?: () => void) =>
    renderToStaticMarkup(
      createElement(ActiveCarrierCard, {
        choice,
        relayAdvertised: true,
        health: outage,
        machine: 'studio',
        now,
        ...(onPairAgain === undefined ? {} : { onPairAgain }),
      }),
    );
  const NINE = 1_000 + 9 * 60_000;
  const TEN = 1_000 + PAIR_AGAIN_AFTER_MS;

  expect(PAIR_AGAIN_AFTER_MS).toBe(10 * 60_000);
  const nine = drawn(NINE, () => undefined);
  expect(nine).not.toContain('data-pair-again');
  expect(nine).not.toContain('If Ferretry was reinstalled there, pair again.');
  const ten = drawn(TEN, () => undefined);
  expect(ten).toContain('data-pair-again-button');
  expect(ten).toContain('If Ferretry was reinstalled there, pair again.');
  expect(ten).toContain('Pair again');
  // Not a verdict: nothing says the machine was replaced or that this browser was refused.
  expect(ten.toLowerCase()).not.toContain('replaced');
  expect(ten.toLowerCase()).not.toContain('removed');
  // A card handed no way to pair (a direct or tunnel pairing) never shows it, however old the outage.
  expect(drawn(TEN + 3_600_000)).not.toContain('data-pair-again');
});

// ── C58: the card is ONE line until the person asks for the rest ─────────────────────────────────────────────────────
// Everything it said before is still there (the why, the preference, who can see what, the runbook); it moved behind
// one tap, it was not deleted.
const preferenceProps = {
  value: 'default' as const,
  onChange: () => undefined,
  availability: { webrtc: true },
};

test('C58 the card draws ONE line (name, live carrier, one button) and keeps every explanation behind it', () => {
  const choice = chooseConnection([{ method: relay, reachable: true }]);
  const card = render(createElement(ActiveCarrierCard, { choice, relayAdvertised: true, preference: preferenceProps }));
  const toggle = card.root.findByProps({ 'data-connection-details-toggle': '' });
  expect(toggle.props['aria-expanded']).toBe(false);
  const details = card.root.findByProps({ 'data-connection-details': '' });
  // Collapsed: the details are in a hidden region, and they hold the whole explanation.
  expect(details.props.hidden).toBe(true);
  const everything = JSON.stringify(card.toJSON());
  for (const fact of [
    'What the parties on this path can and cannot see',
    'data-self-hosting-note',
    'Self-hosting runbook',
    'data-carrier-preference-control',
    choice.reason,
  ])
    expect(everything).toContain(fact);
  // Outside the details there is nothing but the heading, the live carrier and the toggle.
  const outside = JSON.stringify(card.toJSON()).split('"data-connection-details"')[0] ?? '';
  expect(outside).toContain('Connection');
  expect(outside).toContain('data-connection-status');
  expect(outside).not.toContain('can and cannot see');
  expect(outside).not.toContain('Self-hosting runbook');
  expect(outside).not.toContain('data-carrier-preference-control');
  // One tap opens it, the carrier choice among it.
  run(() => toggle.props.onClick());
  expect(card.root.findByProps({ 'data-connection-details': '' }).props.hidden).toBe(false);
  expect(card.root.findByProps({ 'data-connection-details-toggle': '' }).props['aria-expanded']).toBe(true);
  run(() => card.unmount());
});

test('C58 an outage keeps ONE sentence and the ONE action that fixes it in view; the advice and the attempts wait behind the tap', () => {
  const outage = {
    kind: 'reconnecting',
    since: 1_000,
    attempt: 3,
    nextAttemptAt: null,
    failures: [],
    cause: 'daemon-unreachable',
    stalled: false,
  } as const;
  const card = render(
    createElement(ActiveCarrierCard, {
      choice: undefined,
      relayAdvertised: true,
      health: outage,
      now: 5_000,
      onRetry: () => undefined,
    }),
  );
  const visible = JSON.stringify(card.toJSON()).split('"data-connection-details"')[0] ?? '';
  expect(visible).toContain('data-connection-retry');
  expect(visible).not.toContain('data-connection-meta');
  expect(JSON.stringify(card.toJSON())).toContain('data-connection-meta');
  run(() => card.unmount());
});

test('while a walk is still looking the card says Connecting…, and a walk that found nothing still says Not connected', () => {
  const lead = (choice: ReturnType<typeof chooseConnection> | undefined): string => {
    const html = renderToStaticMarkup(
      createElement(ActiveCarrierCard, { choice, connecting: true, relayAdvertised: true }),
    );
    return (/data-connection-status="none">(.*?)<\/p>/u.exec(html)?.[1] ?? '').replace(/<[^>]+>/gu, '');
  };
  expect(lead(undefined)).toBe('Connecting…');
  expect(lead(chooseConnection([{ method: direct, reachable: false, detail: 'refused' }]))).toBe('Not connected');
});
