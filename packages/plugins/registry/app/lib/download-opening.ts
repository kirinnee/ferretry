/** One operation owner per tab arrival. Route lifetime never owns a one-time store fetch or its delivery. */
import { DaemonCallError } from '@ferretry/app';
import type {
  RegistryLinkOpenRequest,
  RegistryLinkOpened,
  RegistryLinkSeed,
  RegistryInstallScope,
} from '../../contract/wire/index.ts';
import { LINK_GONE_SENTENCE, LINK_REVIEW_ENDED_SENTENCE } from '../../contract/wire/index.ts';
import type { ChosenInstall } from '../features/shared/shared-item-sheet.tsx';
import { readyForDownload, deliverDownload } from '../features/registries/link-open-api.ts';
import { installRefusal } from '../features/registries/registry-install-model.ts';
import type { DownloadLinkTab } from './download-link-tab.ts';
import { DownloadNotSpent, type DownloadLinkNetwork, type DownloadPeek } from './download-link-network.ts';

export const LOST_DOWNLOAD =
  'The download did not finish. A link that opens once may already be used; ask for a new one.';
export const NO_DOWNLOAD_SCOPE =
  'This device may not install here. The link has not been used. Open it on a device that may.';
interface OpeningState {
  readonly busy: boolean;
  readonly failure: string | null;
  readonly retry: boolean;
  readonly chosen: ChosenInstall | null;
  readonly opened: RegistryLinkOpened | null;
  readonly scopes: readonly RegistryInstallScope[];
}
class DownloadOpening {
  #state: OpeningState = { busy: false, failure: null, retry: false, chosen: null, opened: null, scopes: [] };
  #pending: RegistryLinkOpenRequest | null = null;
  #peek: Promise<DownloadPeek> | undefined;
  #listeners = new Set<() => void>();
  constructor(
    readonly tab: DownloadLinkTab,
    readonly arrival: number,
  ) {}
  readonly snapshot = (): OpeningState => this.#state;
  readonly subscribe = (run: () => void): (() => void) => {
    this.#listeners.add(run);
    return () => {
      this.#listeners.delete(run);
    };
  };
  #patch(value: Partial<OpeningState>): void {
    this.#state = { ...this.#state, ...value };
    for (const run of this.#listeners) run();
  }
  peek(network: DownloadLinkNetwork, seed: RegistryLinkSeed, origin: string, retry = false): Promise<DownloadPeek> {
    if (retry || this.#peek === undefined) this.#peek = network.peek(seed, origin);
    return this.#peek;
  }
  async ready(chosen: ChosenInstall): Promise<readonly RegistryInstallScope[]> {
    const create = chosen.host.createClient;
    if (create === undefined) throw Error('No chosen machine client.');
    try {
      const answer = await readyForDownload(await create(chosen.machine.connection));
      if (!answer.scopes.length) throw Error(NO_DOWNLOAD_SCOPE);
      return answer.scopes;
    } catch (error) {
      if (error instanceof DaemonCallError && error.status === 404)
        throw Error('Update Ferretry on this machine before opening download links. The link has not been used.');
      throw error;
    }
  }
  async #send(): Promise<void> {
    const { chosen } = this.#state;
    const request = this.#pending;
    if (chosen === null || request === null || chosen.host.createClient === undefined) return;
    const received = await deliverDownload(await chosen.host.createClient(chosen.machine.connection), request);
    this.#pending = null;
    if (this.tab.arrival === this.arrival) this.tab.opened(chosen.machine.connection.daemonId, received);
    this.#patch({ opened: received, retry: false, failure: null });
  }
  #deliveryFailed(error: unknown): void {
    if (error instanceof DaemonCallError && error.code?.startsWith('registry_')) {
      this.#pending = null;
      const refusal = installRefusal(error);
      this.#patch({ retry: false, failure: refusal.previewAgain ? LINK_REVIEW_ENDED_SENTENCE : refusal.sentence });
    } else
      this.#patch({ retry: true, failure: 'The copy is verified and kept in this tab. Send it to the machine again.' });
  }
  async open(
    chosen: ChosenInstall,
    seed: RegistryLinkSeed,
    origin: string,
    network: DownloadLinkNetwork,
  ): Promise<void> {
    if (this.#state.busy || this.#pending !== null || this.#state.opened !== null) return;
    this.#patch({ busy: true, failure: null, chosen });
    let fetching = false;
    try {
      const scopes = await this.ready(chosen);
      this.#patch({ scopes });
      if (this.tab.arrival !== this.arrival || this.tab.read()?.state !== 'seed')
        throw Error('This link expired in this tab. Open the original link again.');
      fetching = true;
      const bundle = await network.open(seed, origin, () => {
        if (this.tab.arrival === this.arrival) this.tab.clear();
      });
      this.#pending = { publisher: seed.publisher, bundle };
      await this.#send();
    } catch (error) {
      if (this.#pending !== null) this.#deliveryFailed(error);
      else if (error instanceof DownloadNotSpent) this.#patch({ failure: error.message });
      else if (fetching) {
        if (this.tab.arrival === this.arrival) this.tab.clear();
        const message = error instanceof Error ? error.message : '';
        this.#patch({
          failure:
            message === LINK_GONE_SENTENCE || message.includes('verified') || message.includes('newer Ferretry')
              ? message
              : LOST_DOWNLOAD,
        });
      } else
        this.#patch({
          failure:
            error instanceof Error &&
            (error.message === NO_DOWNLOAD_SCOPE || error.message.startsWith('Update Ferretry'))
              ? error.message
              : 'The machine is not ready. Connect and unlock it, then try again. The link has not been used.',
        });
    } finally {
      this.#patch({ busy: false });
    }
  }
  async resend(): Promise<void> {
    if (this.#state.busy || this.#pending === null) return;
    this.#patch({ busy: true, failure: null });
    try {
      await this.#send();
    } catch (error) {
      this.#deliveryFailed(error);
    } finally {
      this.#patch({ busy: false });
    }
  }
  clear(): void {
    if (this.#state.busy) return;
    this.#pending = null;
    this.#patch({ retry: false, opened: null, chosen: null });
  }
}
const owners = new WeakMap<DownloadLinkTab, DownloadOpening>();
export function downloadOpening(tab: DownloadLinkTab): DownloadOpening {
  let owner = owners.get(tab);
  if (owner === undefined || owner.arrival !== tab.arrival) {
    owner = new DownloadOpening(tab, tab.arrival);
    owners.set(tab, owner);
  }
  return owner;
}
