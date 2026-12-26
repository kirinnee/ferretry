import { defaultSendTrackerSettings, KeyedSerialExecutor, type SessionId } from '../contract/index.ts';
import type { AttemptStores } from './adapters/attempt-stores.ts';
import { buildSendHalf, type SendHalfDeps } from './send-half.ts';
import { NativeCoordinator } from './lib/attempts/native-coordinator.ts';
import { nativePublication } from './lib/attempts/native-publication.ts';
import { OwnedSendActs } from './lib/attempts/owned-acts.ts';
import { RetrySends, retryChildView } from './lib/attempts/retry-sends.ts';
import { retryRequest } from './lib/attempts/retry-source.ts';

/** One native owner graph, with the ordinary send door retained for ordered returns and a person's new-id Retry. */
export function buildNativeSendHalf(deps: Omit<SendHalfDeps, 'tail'>, attempts: Pick<AttemptStores, 'open'>) {
  let send!: ReturnType<typeof buildSendHalf>;
  const publication = nativePublication({
    ledger: deps.ledger,
    ferrets: deps.ferrets,
    ...(deps.claude === undefined ? {} : { claude: deps.claude }),
    notify: async (sender, ferret, row, dedupeId) => await send.failureNotifier.notify(sender, ferret, row, dedupeId),
    arrived: async (sender, ferret, row, dedupeId) => await send.failureNotifier.arrived(sender, ferret, row, dedupeId),
  });
  const coordinator = new NativeCoordinator({
    ledger: deps.ledger,
    ferrets: deps.ferrets,
    clock: deps.kernel.clock,
    open: async ferret => await attempts.open(ferret),
    // Include the channel writer's whole budget before the existing receipt allowance. Native timeouts remain
    // uncertain, never an absence claim or permission to send again.
    proofWindowMs: defaultSendTrackerSettings.channelReceiptMs + (deps.claude?.writeBudgetMs ?? 0),
    ...(deps.claude === undefined ? {} : { claude: deps.claude }),
    resume: async (ferret, sendId) => await send.resumeMailbox(ferret, sendId),
    prepareTyped: async (ferret, entry) => await send.prepareTailTyped(ferret, entry),
    mask: async text => await deps.kernel.redaction.read(scope => scope.text(text)),
    ...publication,
    warn: message => deps.kernel.log.warn(message),
  });
  const acts = new OwnedSendActs({
    ledger: deps.ledger,
    inspect: coordinator.inspect.bind(coordinator),
    clock: deps.clock,
    changed: ferret => coordinator.changed(ferret),
  });
  const retries = new RetrySends({
    ledger: deps.ledger,
    queue: deps.queue,
    serial: new KeyedSerialExecutor(),
    mint: () => String(deps.kernel.ids.mint('send')),
    admit: coordinator.admitRetry.bind(coordinator),
    submit: async (ferret, source, sendId) => await send.submit(ferret, retryRequest(source, sendId)),
  });
  const tail = Object.assign(coordinator, {
    acts: acts.gate,
    retry: async (ferret: SessionId, sendId: string, force: boolean) => {
      const child = await retries.retry(ferret, sendId, force);
      return child === undefined ? undefined : retryChildView(child);
    },
  });
  send = buildSendHalf({ ...deps, tail });
  return { send, coordinator };
}
