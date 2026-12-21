import type { InputTargetAdapter } from '@ferretry/core-vault/contract';
import type { ActRunner, FerretId } from '@ferretry/kernel/contract';
import type { ChangePage, MachineChangePorts } from './machine-change.ts';
import { RecoveryPage, type RecoveryBrowser, type RecoveryControl } from './recovery-page.ts';

/**
 * THE MACHINE'S CHANGE WINDOW AS A PAGE (W4-1b): reads through the same guarded recovery reader the sign-in window uses, and
 * writes through the page input target — the ONE boundary every write into a page passes (the Browsers switch, the person-took-it-over
 * check, the document and field re-check in the page's own queue). Nothing here types around it.
 *
 * Each write first re-finds its boxes (`observe`), and types only when the page's origin is still the one this window was opened
 * on: a redirect to another site between the read and the write types nothing.
 */
export interface ChangePageDeps {
  readonly browser: RecoveryBrowser;
  readonly act: ActRunner;
  readonly adapter: Pick<InputTargetAdapter, 'observe' | 'type'>;
}

export function changePageOf(deps: ChangePageDeps): MachineChangePorts['pageOf'] {
  return (ask, control: RecoveryControl): ChangePage => {
    const view = new RecoveryPage(
      deps.browser,
      deps.act,
      {
        sessionId: ask.ferret,
        page: ask.page,
        identity: ask.identity,
        from: ask.host,
        origin: new URL(ask.url).origin,
      },
      control,
    );
    const target = { kind: 'page' as const, key: ask.page };
    return {
      read: async () => await view.read([]),
      picture: async snapshot => await view.picture(snapshot),
      type: async (_snapshot, values, submit) => {
        const fields = values.map((value, index) => ({
          id: `box${String(index)}`,
          element: { kind: 'selector' as const, selector: value.selector },
        }));
        const seen = await deps.adapter.observe(ask.ferret as FerretId, target, fields);
        if (!seen.ok || seen.facts.kind !== 'page') return 'refused';
        if (seen.facts.origin !== new URL(ask.url).origin) return 'refused';
        const result = await deps.adapter.type(
          ask.ferret as FerretId,
          target,
          values.map((value, index) => ({ field: `box${String(index)}`, text: value.text })),
          submit,
          seen.facts,
        );
        return result === 'typed' ? 'typed' : result === 'uncertain' ? 'uncertain' : 'refused';
      },
    };
  };
}
