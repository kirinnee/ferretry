/**
 * THE SSH KEY ACCOUNT, ON SCREEN (W3-3b): the public key to copy and nothing of the private one; a server is unusable until the
 * owner presses the one fingerprint it showed; and the request card of a ferret that wants to ssh says where, and sends the
 * revision it showed.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountSshPanel } from '../../../app/features/accounts/account-ssh-panel.tsx';
import { SshGrantCard, sshGrantKind } from '../../../app/features/sign-in-approval/ssh-grant-kind.tsx';
import { sshAnswerOutcome, sshFacts, sshLead, sshScope } from '../../../app/lib/ssh-grant-card.ts';
import { AccountSummarySchema } from '../../../contract/routes/index.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const AT = '2026-12-21T10:00:00.000Z';
const FP = `SHA256:${'A'.repeat(43)}`;
const HOST_FP = `SHA256:${'B'.repeat(43)}`;
const PUBLIC = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFAKEPUBLICKEYFORTHETEST ferretry';
const SERVER = 'ss_00000001';
const PASTED = `-----BEGIN-FAKE-PRIVATE-${'X'.repeat(40)}`;

const summary = (ssh?: object) =>
  AccountSummarySchema.parse({
    id: 'DEPLOY',
    label: 'Deploy',
    kind: 'ssh-key',
    fields: { password: false },
    factors: [],
    signIns: [],
    createdAt: AT,
    updatedAt: AT,
    ...(ssh === undefined ? {} : { ssh }),
  });
const KEYED = (pinned: object[] = []) =>
  summary({
    publicKey: PUBLIC,
    fingerprint: FP,
    servers: [
      { id: SERVER, user: 'deploy', host: 'box.example', port: 2200, target: 'deploy@box.example:2200', pinned },
    ],
  });

const panel = async (account: ReturnType<typeof summary>, answer: (call: Call) => unknown = () => account) => {
  const fake = fakeClient(answer);
  let changed = 0;
  const view = await mount(
    <AccountSshPanel account={account} busy={false} client={fake.client} onChanged={() => (changed += 1)} />,
  );
  mounted.push(view);
  await settle();
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  return { q, view, calls: fake.calls, changed: () => changed };
};

describe('an SSH key account', () => {
  it('should offer Make one and a write-only box before there is a key, and send exactly what was pressed', async () => {
    const t = await panel(summary());
    expect(t.q('[data-accounts-ssh-panel="empty"]')).not.toBeNull();
    expect(t.q('[data-accounts-ssh-servers]')).toBeNull();
    await click(t.q('[data-accounts-ssh-make]'));
    await settle();
    expect(t.calls.map(call => [call.route, call.body])).toEqual([['POST /v1/accounts/:id/ssh-key', { make: true }]]);
    expect(t.changed()).toBe(1);
    const box = t.q('[data-accounts-ssh-paste]') as HTMLInputElement;
    expect(box.type).toBe('password');
    expect((t.q('[data-accounts-ssh-add]') as HTMLButtonElement).disabled).toBe(true);
    await typeInto(box, PASTED);
    expect((t.q('[data-accounts-ssh-add]') as HTMLButtonElement).disabled).toBe(false);
    await click(t.q('[data-accounts-ssh-add]'));
    await settle();
    expect(t.calls[1]?.body).toEqual({ privateKey: PASTED });
    expect(t.view.container.textContent).not.toContain('FAKE-PRIVATE');
    expect(box.value).toBe('');
  });

  it('should show the public key and fingerprint, say the private key is hidden, and ask twice before a new key', async () => {
    const t = await panel(KEYED());
    expect(t.q('[data-accounts-ssh-public]')?.textContent).toBe(PUBLIC);
    expect(t.q('[data-accounts-ssh-fingerprint]')?.textContent).toBe(FP);
    expect(t.view.container.textContent).toContain('hidden');
    expect(t.view.container.querySelector('[data-onboarding-copy="Copy the public key"]')).not.toBeNull();
    await click(t.q('[data-accounts-ssh-replace]'));
    expect(t.q('[data-accounts-ssh-replace-warning]')).not.toBeNull();
    expect(t.calls).toEqual([]);
    await click(t.q('[data-accounts-ssh-replace-confirm]'));
    await settle();
    expect(t.calls[0]?.body).toEqual({ make: true });
  });

  it('should add a server only as user@host[:port], and say when it is not usable yet', async () => {
    const t = await panel(KEYED());
    expect(t.q('[data-accounts-ssh-server-target]')?.textContent).toBe('deploy@box.example:2200');
    expect(t.q('[data-accounts-ssh-unpinned]')).not.toBeNull();
    const add = t.q('[data-accounts-ssh-server-add]') as HTMLButtonElement;
    await typeInto(t.q('[data-accounts-ssh-target]'), 'not a target');
    expect(add.disabled).toBe(true);
    await typeInto(t.q('[data-accounts-ssh-target]'), 'deploy@other.example');
    expect(add.disabled).toBe(false);
    await click(add);
    await settle();
    expect(t.calls[0]).toMatchObject({
      route: 'POST /v1/accounts/:id/ssh-servers',
      body: { target: 'deploy@other.example' },
    });
    await click(t.q('[data-accounts-ssh-server-remove]'));
    await settle();
    expect(t.calls[1]?.path).toBe(`/v1/accounts/DEPLOY/ssh-servers/${SERVER}`);
  });

  it('should pin a host key only when the owner presses the one fingerprint it showed', async () => {
    const t = await panel(KEYED(), call =>
      call.route.startsWith('GET')
        ? { server: SERVER, seen: [{ type: 'ssh-ed25519', key: 'AAAA', fingerprint: HOST_FP }] }
        : KEYED([{ type: 'ssh-ed25519', fingerprint: HOST_FP }]),
    );
    expect(t.q('[data-accounts-ssh-pin]')).toBeNull();
    await click(t.q('[data-accounts-ssh-look]'));
    await settle();
    expect(t.calls.map(call => call.route)).toEqual(['GET /v1/accounts/:id/ssh-servers/:server/host-key']);
    expect(t.q('[data-accounts-ssh-seen]')?.textContent).toContain(HOST_FP);
    await click(t.q('[data-accounts-ssh-pin]'));
    await settle();
    expect(t.calls[1]).toMatchObject({
      route: 'PUT /v1/accounts/:id/ssh-servers/:server/pin',
      body: { fingerprint: HOST_FP },
    });
    expect(t.q('[data-accounts-ssh-seen]')).toBeNull();
  });

  it('should show a pinned server’s fingerprint and say in words when a call is refused', async () => {
    const t = await panel(KEYED([{ type: 'ssh-ed25519', fingerprint: HOST_FP }]), () => {
      throw new Error('That host key is not the one the server shows.');
    });
    expect(t.q('[data-accounts-ssh-pinned]')?.textContent).toContain(HOST_FP);
    expect(t.q('[data-accounts-ssh-unpinned]')).toBeNull();
    await click(t.q('[data-accounts-ssh-look]'));
    await settle();
    expect(t.q('[data-accounts-ssh-problem]')?.textContent).toContain('not the one the server shows');
  });
});

describe('a ferret’s request to ssh (Ask first)', () => {
  const card = { ask: 'A7', revision: 3, raisedAt: AT, ferret: 'F1', target: 'deploy@box.example:2200' };

  it('should say only the ferret and the server, never the account or the key', () => {
    expect(sshFacts(card, 'Mina')).toEqual({ ferret: 'Mina', site: 'deploy@box.example:2200' });
    expect(sshLead(card, 'Mina')).toContain('deploy@box.example:2200');
    expect(sshScope(card, 'Mina')).toContain('no other server');
    expect(sshAnswerOutcome({ kind: 'granted' }).done).toBe(true);
    expect(sshAnswerOutcome({ kind: 'declined' }).words).toContain('Nothing was granted');
    expect(sshAnswerOutcome({ kind: 'changed' }).done).toBe(false);
    expect(sshAnswerOutcome({ kind: 'no-card' }).done).toBe(true);
  });

  it('should send the ask and revision the card showed, and finish on a yes', async () => {
    const sent: boolean[] = [];
    let done = 0;
    const view = await mount(
      <SshGrantCard
        card={card}
        ferretName="Mina"
        onAnswer={async yes => (sent.push(yes), { kind: 'granted' as const })}
        onDone={() => (done += 1)}
        onRefresh={() => undefined}
      />,
    );
    mounted.push(view);
    await click(view.container.querySelector('[data-ssh-grant-yes]'));
    await settle();
    expect(sent).toEqual([true]);
    expect(done).toBe(1);
  });

  it('should keep the card and say so when it changed, and show a refusal in words', async () => {
    let refreshed = 0;
    const answers = [{ kind: 'changed' as const }, new Error('The machine is busy.')];
    const view = await mount(
      <SshGrantCard
        card={card}
        ferretName="Mina"
        onAnswer={async () => {
          const next = answers.shift();
          if (next instanceof Error) throw next;
          return next ?? { kind: 'no-card' as const };
        }}
        onDone={() => undefined}
        onRefresh={() => (refreshed += 1)}
      />,
    );
    mounted.push(view);
    await click(view.container.querySelector('[data-ssh-grant-no]'));
    await settle();
    expect(refreshed).toBe(1);
    expect(view.container.querySelector('[data-ssh-grant-notice]')?.textContent).toContain('changed');
    await click(view.container.querySelector('[data-ssh-grant-no]'));
    await settle();
    expect(view.container.querySelector('[data-ssh-grant-notice]')?.textContent).toContain('busy');
  });

  it('should list the daemon’s cards under their ask, naming the ferret from the machine’s list', async () => {
    const fake = fakeClient(call =>
      call.route === 'GET /v1/ssh-grants'
        ? { cards: [card] }
        : call.route.startsWith('POST')
          ? { kind: 'granted' }
          : [],
    );
    const kind = sshGrantKind(fake.client);
    const cards = await kind.list();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ key: 'A7', ask: 'A7', pending: true, title: 'SSH key request' });
    const none = await sshGrantKind(fakeClient(() => ({ cards: [] })).client).list();
    expect(none).toEqual([]);
  });
});
