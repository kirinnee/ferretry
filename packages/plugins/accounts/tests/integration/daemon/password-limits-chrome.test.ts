import { afterAll, beforeAll, describe, it } from 'bun:test';
import should from 'should';
import { createElement } from 'react';
import { interact, mount, must, unregisterDom } from '@ferretry/app/testing';
import type { BrowserIdentityGuide } from '@ferretry/plugin-browsers/contract';
import {
  GeneratePasswordRequestSchema,
  proposedOrder,
  RecipeStepsSchema,
  stepsRecipe,
} from '../../../contract/routes/index.ts';
import { AccountPassword } from '../../../app/features/accounts/account-password.tsx';
import { fakeClient } from '../../support/app/fake-client.ts';
import { PASSWORD_RULES_MAX } from '../../../../browsers/daemon/challenges/recognise.ts';
import { LoginRecovery } from '../../../../browsers/daemon/tools/recovery.ts';
import { browserKernel } from '../../../../browsers/tests/support/kernel.ts';
import { CLOCK, CountingSealed, daemonOver, MemoryLoginIndex } from '../../unit/daemon/support.ts';
import { SESSION, pages, startWorld, stopWorld } from '../../support/daemon/identity-recovery-world.ts';

/** A site's password limits, read by a real Chrome, reach the generator. The world is in `identity-recovery-world.ts`. */
describe.if(process.platform === 'linux')('password limits from a real page (W-124 U7)', () => {
  beforeAll(async () => {
    await startWorld();
  }, 60_000);

  afterAll(stopWorld);

  it('should carry HTML bounds and late passwordrules through a real browser and approved recipe into generation, preserving the seal on refusal', async () => {
    const click = async (element: Element | null) =>
      await interact(() => (must(element, 'generator button') as HTMLElement).click());
    for (const { minimum, rulesOnly, oversize } of [
      { minimum: 10, rulesOnly: false, oversize: false },
      { minimum: 10000, rulesOnly: false, oversize: false },
      { minimum: 10, rulesOnly: true, oversize: false },
      { minimum: 10000, rulesOnly: true, oversize: false },
      // A rule too long to read whole: the page sends no text and no limits, only a refusal.
      { minimum: 10, rulesOnly: true, oversize: true },
    ]) {
      // The site's effective length and alphabet clauses follow more than 128 characters of valid rules.
      const rules = oversize
        ? `${' '.repeat(PASSWORD_RULES_MAX + 1)}maxlength: 12; allowed: digit`
        : rulesOnly
          ? `${'required: digit; '.repeat(12)}minlength: ${String(minimum)}; maxlength: 12; allowed: digit`
          : 'allowed: lower, upper, digit';
      const bounds = rulesOnly ? '' : `minlength="${String(minimum)}" ${minimum === 10 ? 'maxlength="12"' : ''}`;
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: () =>
          new Response(
            `<form><label>Password<input type="password" autocomplete="current-password" ${bounds} passwordrules="${rules}"></label></form>`,
            { headers: { 'content-type': 'text/html' } },
          ),
      });
      const url = new URL(server.url);
      const opened = await pages.openPage(SESSION, 'limits', { identity: 'work', url: url.href });
      const index = new MemoryLoginIndex();
      const sealed = new CountingSealed();
      const w = daemonOver(index, sealed);
      await w.directory.putAccount('LIMITED', { label: 'Limited site', password: 'prior-working-password' });
      const signIn = await w.directory.addSignIn('LIMITED', {
        place: { kind: 'site', domains: [url.hostname], match: [url.hostname] },
      });
      let observed = false;
      const guide: BrowserIdentityGuide = {
        identityFor: async () => ({ identity: 'work' }),
        names: async () => [],
        beginSignIn: async () => ({ release: () => undefined }),
        next: async () => ({ do: 'hand-over' }),
        seen: async ask => {
          const steps = RecipeStepsSchema.parse(proposedOrder(undefined, ask.steps));
          if (oversize) should(steps[0]?.limits).eql({ unreadable: true });
          else {
            should(steps[0]?.limits?.minLength).equal(minimum);
            should(steps[0]?.limits?.classes).eql(rulesOnly ? ['digit'] : ['upper', 'lower', 'digit']);
            if (rulesOnly || minimum === 10) should(steps[0]?.limits?.maxLength).equal(12);
          }
          await w.directory.proposeSignIn(signIn.id, {
            id: 'rp_0000000000000001',
            recipe: stepsRecipe(steps),
            steps,
            why: 'Observed sign-in steps',
            sessionId: SESSION,
            proposedAt: CLOCK.now(),
          });
          await w.directory.decideSignIn(signIn.id, 'rp_0000000000000001', 'approve');
          observed = true;
        },
      };
      let view: Awaited<ReturnType<typeof mount>> | undefined;
      try {
        const recovery = new LoginRecovery({
          guide: () => guide,
          browser: pages,
          act: browserKernel().kernel.act,
          raise: async () => {
            throw new Error('no input is needed to read limits');
          },
          sleep: async () => undefined,
          nowMs: Date.now,
          profileOf: async () => 'work',
        });
        await recovery.recover(
          { sessionId: SESSION, page: opened.id, identity: 'work', from: url.host, origin: url.origin },
          {
            lifetime: pages.pageLifetime(opened.id),
            guard: () => undefined,
            handOver: async () => undefined,
          },
        );
        should(observed).be.true();
        const listing = await w.directory.list();
        const before = JSON.stringify(index.accounts);
        const beforeSealed = JSON.stringify(await sealed.read());
        const transport = fakeClient(call =>
          w.directory.generatePassword('LIMITED', GeneratePasswordRequestSchema.parse(call.body)),
        );
        view = await mount(
          createElement(AccountPassword, {
            account: must(listing.accounts[0], 'limited account'),
            signIns: listing.signIns,
            client: transport.client,
            busy: false,
            onSaved: () => undefined,
          }),
        );
        // Open, make, confirm replacement. No owner types a bound or a rule, and the daemon really generates and seals.
        await click(view.container.querySelector('[data-accounts-generator-open]'));
        await click(view.container.querySelector('[data-accounts-generator-make]'));
        await click(view.container.querySelector('[data-accounts-generator-make]'));
        await interact(async () => await new Promise(resolve => setTimeout(resolve, 0)));
        should(transport.calls.length).equal(oversize ? 0 : 1);
        if (oversize) {
          should(view.container.textContent).containEql('could not be read in full');
          should(JSON.stringify(index.accounts)).equal(before);
          should(JSON.stringify(await sealed.read())).equal(beforeSealed);
          should(await w.vault.fill('LIMITED', 'password', 0)).equal('prior-working-password');
        } else if (minimum === 10) {
          const password = await w.vault.fill('LIMITED', 'password', 0);
          should(password.length).be.within(10, 12);
          should(password).match(rulesOnly ? /^\d+$/u : /^[A-Za-z0-9]+$/u);
          should(view.container.textContent).containEql('12 characters');
        } else {
          should(view.container.textContent).containEql('more than 1024 characters');
          should(JSON.stringify(index.accounts)).equal(before);
          should(JSON.stringify(await sealed.read())).equal(beforeSealed);
          should(await w.vault.fill('LIMITED', 'password', 0)).equal('prior-working-password');
        }
      } finally {
        await view?.unmount();
        await unregisterDom();
        await pages.closePage(SESSION, opened.id);
        server.stop(true);
      }
    }
  }, 120_000);
});
