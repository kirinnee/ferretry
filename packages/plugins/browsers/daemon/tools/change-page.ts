import { createHash } from 'node:crypto';
import type { InputTargetAdapter, PageFacts } from '@ferretry/core-vault/contract';
import type { ActRunner, FerretId } from '@ferretry/kernel/contract';
import type { ChangePage, MachineChangePorts } from './machine-change.ts';
import { RecoveryPage, type RecoveryBrowser, type RecoveryControl, type RecoverySnapshot } from './recovery-page.ts';
import { pageTarget, writeAct } from '../pages/acts.ts';
import type { BrowserInputFacts } from '../target/lib/contracts.ts';

/** Reads and binds the original form before any credential is released; writes through the ordinary page input target. */
export interface ChangePageDeps {
  readonly browser: RecoveryBrowser;
  readonly act: ActRunner;
  readonly adapter: Pick<InputTargetAdapter, 'observe' | 'type'>;
}

export function changePageOf(deps: ChangePageDeps): MachineChangePorts['pageOf'] {
  return (ask, control: RecoveryControl): ChangePage => {
    const origin = new URL(ask.url).origin;
    const originDigest = createHash('sha256').update(origin).digest('hex');
    const view = new RecoveryPage(
      deps.browser,
      deps.act,
      {
        sessionId: ask.ferret,
        page: ask.page,
        identity: ask.identity,
        from: ask.host,
        origin,
      },
      control,
    );
    const target = { kind: 'page' as const, key: ask.page };
    const observed = new WeakMap<RecoverySnapshot, { facts: PageFacts; selectors: readonly string[] }>();
    return {
      read: async (names = []) => {
        const snapshot = await view.read(names);
        if (snapshot === undefined || snapshot.top !== origin) return undefined;
        const form = snapshot.facts.change;
        const selectors =
          form?.kind === 'form'
            ? [form.current, form.next, form.confirm].filter((s): s is string => s !== undefined)
            : snapshot.facts.fields.map(field => field.selector);
        if (selectors.length === 0) return snapshot;
        const seen = await deps.adapter.observe(
          ask.ferret as FerretId,
          target,
          selectors.map((selector, index) => ({
            id: `box${String(index)}`,
            element: { kind: 'selector' as const, selector },
          })),
        );
        if (
          !seen.ok ||
          seen.facts.kind !== 'page' ||
          seen.facts.origin !== origin ||
          seen.facts.navigationId !== snapshot.document ||
          !seen.facts.secure ||
          seen.facts.fields.length !== selectors.length ||
          seen.facts.fields.some(
            field =>
              field.unread || field.frameOrigin !== origin || field.field.formActionOriginDigest !== originDigest,
          )
        )
          return undefined;
        await view.check(snapshot);
        observed.set(snapshot, { facts: seen.facts, selectors });
        return snapshot;
      },
      navigate: async url => {
        if (new URL(url).origin !== origin) throw new Error('The password window must stay on its approved origin.');
        await writeAct(
          deps.act,
          pageTarget(ask.page),
          'navigate',
          async () =>
            await deps.browser.actOnPage(
              ask.ferret,
              ask.page,
              { action: 'navigate', url },
              control.guard(undefined, async () => undefined),
            ),
        );
      },
      picture: async snapshot => await view.picture(snapshot),
      type: async (snapshot, values, submit) => {
        const original = observed.get(snapshot);
        if (
          original === undefined ||
          values.length === 0 ||
          values.some(value => !original.selectors.includes(value.selector))
        )
          return 'refused';
        let expected: BrowserInputFacts = original.facts;
        if (snapshot.facts.change?.kind === 'form') {
          const [account] = snapshot.facts.accounts ?? [];
          const name = account === undefined ? undefined : snapshot.names[account];
          if (snapshot.facts.accounts?.length !== 1 || name === undefined || name === '') return 'refused';
          expected = { ...expected, sessionAccount: name };
        }
        await view.check(snapshot);
        // The same worker write checks the approved account as well as document, nodes and full form destination digests.
        const result = await deps.adapter.type(
          ask.ferret as FerretId,
          target,
          values.map(value => ({
            field: `box${String(original.selectors.indexOf(value.selector))}`,
            text: value.text,
          })),
          submit,
          expected,
        );
        return result === 'typed' ? 'typed' : result === 'uncertain' ? 'uncertain' : 'refused';
      },
    };
  };
}
