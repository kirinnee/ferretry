/**
 * The browser entry for "Settings › Registries when the list cannot be read": the REAL `RegistrySurface` over a fake machine
 * that refuses the registry list until the person presses Try again (a read marked `quiet: false`).
 * `window.__registryReads` lists each list read: `false` for a person's press, `null` for the page's own read.
 *
 *   ?theme=<family>-<mode>
 */
import { DaemonCallError } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { RegistrySurface } from '../../../../app/features/registries/registries-surface.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import type { RegistryClient } from '../../../../app/lib/registry-client.ts';
import { DIGEST, ownedRegistry } from '../../../unit/app/support/registry-views.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const seen = window as unknown as { __registryReads: (false | null)[] };
seen.__registryReads = [];

const items = (['skill', 'mcp', 'tool'] as const).map(
  (kind, index) =>
    ownedRegistry(
      {},
      {
        itemId: `itm_${String.fromCharCode(97 + index).repeat(22)}`,
        kind,
        name: `${kind}-tools`,
        sourceState: 'unchanged',
        source:
          kind === 'tool'
            ? { kind: 'tool', name: 'tool-tools', digest: DIGEST }
            : kind === 'mcp'
              ? { kind: 'mcp', id: 'test-mcp', name: 'mcp-tools' }
              : { kind: 'skill', path: `/skills/${kind}-tools/SKILL.md` },
      },
    ).items[0]!,
);

const client = {
  request: async (path: string, _schema: unknown, init?: { quiet?: false }) => {
    if (path === '/v1/registry-links') return { links: [], max: 50 };
    const pressed = init?.quiet === false;
    seen.__registryReads.push(pressed ? false : null);
    if (!pressed && !path.includes('sourceState'))
      throw new DaemonCallError(500, 'unreadable', 'This machine did not answer the list of registries.');
    return { registries: [ownedRegistry({ items })] };
  },
} as unknown as RegistryClient;

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="mx-auto max-w-2xl p-panel">
    <RegistrySurface connection={daemonConnection({ daemonId: 'alpha' })} createClient={async () => client} />
  </div>,
);
