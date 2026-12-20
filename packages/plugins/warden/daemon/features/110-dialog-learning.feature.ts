import { StateMachineMembers } from '../adapters/index.ts';
import { maskedRedactor } from '../lib/masked-redactor.ts';
import { dialogLearnService } from '../dialog-learn.ts';
import { DIALOG_PROPOSALS_REF } from '../lib/dialog-learn.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({ kernel, ferrets }: Pick<WardenContext, 'kernel' | 'ferrets'>) {
  // ── teaching Ferretry a screen it does not know: a proposal the owner reads, then saves ──
  const dialogProposals = new StateMachineMembers(kernel.state, DIALOG_PROPOSALS_REF);
  const dialogLearn = dialogLearnService({
    ferrets,
    config: kernel.config,
    state: kernel.state,
    mask: async text => await maskedRedactor(kernel.redaction).batch(async scrub => await scrub.text(text)),
    proposals: dialogProposals,
    record: (type, data) => kernel.log.info(type, data),
  });

  return { bindings: { dialogProposals, dialogLearn } };
}

export default {
  id: 'dialog-learning',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
