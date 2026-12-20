import type { HookInvoker } from '@ferretry/kernel/manifest';
import { AcpHarnessKeySchema } from '../../contract/harness-key.ts';
import { AcpHarnesses } from '../../contract/hooks/acp-harnesses.hook.ts';
import { Harnesses } from '../../contract/hooks/harnesses.hook.ts';
import type { Harness, HarnessKey } from '../../contract/index.ts';

type HarnessHooks = Pick<HookInvoker, 'provider' | 'providers'>;

/** Every core reader uses this dispatch. ACP supplies its directory; each launch rechecks registry approval. */
export function harnessFrom(hooks: HarnessHooks, key: HarnessKey): Harness | undefined {
  if (key.startsWith('acp:')) {
    if (!AcpHarnessKeySchema.safeParse(key).success) return undefined;
    const source = hooks.provider(AcpHarnesses, 'acp');
    if (source === 'unavailable') return undefined;
    try {
      const found = source.resolve(key);
      return found?.key === key && found.runner === 'acp' ? found : undefined;
    } catch {
      return undefined;
    }
  }
  const found = hooks.provider(Harnesses, key);
  return found === 'unavailable' ? undefined : found;
}

export function harnessKeysFrom(hooks: HarnessHooks): readonly HarnessKey[] {
  const builtins = [...hooks.providers(Harnesses).keys()];
  const source = hooks.provider(AcpHarnesses, 'acp');
  if (source === 'unavailable') return builtins;
  try {
    return [
      ...new Set([
        ...builtins,
        ...source
          .keys()
          .filter(key => AcpHarnessKeySchema.safeParse(key).success && harnessFrom(hooks, key) !== undefined),
      ]),
    ];
  } catch {
    return builtins;
  }
}
