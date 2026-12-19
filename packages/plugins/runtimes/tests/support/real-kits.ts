/** The real kits of the two shipped harnesses, for a test that materialises runtimes (a missing kit leaves its harness's runtimes unavailable). */
import { claudeRuntimesKit } from '../../../claude-code/daemon/lib/runtimes-kit/index.ts';
import { codexRuntimesKit } from '../../../codex/daemon/lib/runtimes-kit/index.ts';
import { type ComponentSourceLookup, sourceHookFor } from '../../daemon/adapters/profile-components.ts';
import { supportedKinds } from '../../daemon/lib/harness-kind.ts';

export const REAL_KITS = new Map([
  ['claude', claudeRuntimesKit],
  ['codex', codexRuntimesKit],
] as const);

/** The owners of the two harnesses' settings, each giving its real kit and no component: what a daemon whose harness plugins are on hands Runtimes. */
export const KIT_OWNERS: ComponentSourceLookup = hook => {
  const kind = supportedKinds().find(candidate => sourceHookFor('settings', candidate) === hook);
  const kit = kind === undefined ? undefined : REAL_KITS.get(kind);
  return kit === undefined ? 'unavailable' : { list: async () => [], read: async () => undefined, kit };
};

/** The two real kits as they are when each harness's own file says `permissionMode: <mode>` (a launch reads that file, nothing else). */
export const realKitsAt = (mode: 'auto' | 'skip'): typeof REAL_KITS =>
  new Map([
    ['claude', { ...claudeRuntimesKit, permissionMode: () => mode }],
    ['codex', { ...codexRuntimesKit, permissionMode: () => mode }],
  ] as const);
