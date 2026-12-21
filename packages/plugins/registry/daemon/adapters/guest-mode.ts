import type { HolderId, SessionMode } from '@ferretry/kernel/contract';
import type { CredentialProvider } from '@ferretry/core-gate/contract';
import type { MemberAuditSink } from '../lib/registry-members/ports.ts';
import type { LiveGuestSessions } from '../lib/registry-public/sessions.ts';

export function guestMode(deps: {
  registries: { publicRegistry(id: string): Promise<boolean>; publicRegistryNow(id: string): boolean };
  live: LiveGuestSessions;
  audit: MemberAuditSink;
  now(): number;
  after(run: () => void, ms: number): void;
}) {
  let generation = 0;
  const windows = new Map<string, { at: number; count: number; armed: boolean }>();
  const record = async (registryId: string, count: number) => {
    await deps.audit
      .record({
        event: 'registry.guest.opened',
        actor: { kind: 'anonymous' },
        outcome: 'succeeded',
        detail: { registryId, count },
      })
      .catch(() => undefined);
  };
  const opened = async (registryId: string) => {
    const now = deps.now();
    const window = windows.get(registryId);
    if (window !== undefined && now - window.at < 60_000) {
      window.count += 1;
      if (!window.armed) {
        window.armed = true;
        deps.after(
          () => {
            if (windows.get(registryId) !== window) return;
            windows.set(registryId, { at: deps.now(), count: 0, armed: false });
            void record(registryId, window.count);
          },
          window.at + 60_000 - now,
        );
      }
      return;
    }
    windows.set(registryId, { at: now, count: 0, armed: false });
    await record(registryId, (window?.count ?? 0) + 1);
  };
  const registryOf = (holder: string) => (holder.startsWith('guest:') ? holder.slice(6) : undefined);
  const credentials: CredentialProvider = {
    standing(holder) {
      const id = registryOf(holder);
      return id !== undefined && deps.registries.publicRegistryNow(id)
        ? { kind: 'member', holder, registries: [id] }
        : 'unknown';
    },
    // Public visibility can change outside this adapter; never cache a guest's standing across requests.
    generation: () => ++generation,
  };
  const mode: SessionMode = {
    principalKind: 'guest',
    async admit(proof) {
      if (proof.mode !== 'guest' || typeof proof.body !== 'object' || proof.body === null) return undefined;
      const id = (proof.body as { registryId?: unknown }).registryId;
      if (typeof id !== 'string' || !(await deps.registries.publicRegistry(id))) return undefined;
      await opened(id);
      return { holder: `guest:${id}` as HolderId };
    },
    watch(holder, watch) {
      const id = registryOf(holder);
      if (id === undefined || !deps.registries.publicRegistryNow(id)) return undefined;
      return deps.live.track(id, watch.session, () => watch.revoked());
    },
  };
  return { mode, credentials };
}
