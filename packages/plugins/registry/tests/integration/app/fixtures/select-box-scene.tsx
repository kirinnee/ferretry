/**
 * The browser entry for "the registries' choices from a list are the app's own SelectBox" (r11 S3d), over fake data:
 *
 *   ?scene=add     the REAL "Add to registry" sheet over nine registries (a list long enough to carry a search field)
 *   ?scene=share   the REAL invite sheet (its "The link works for" list has five options: no scroll bar, search only on a phone)
 *   &theme=<family>-<mode>
 *
 * The machine's registry client is faked: every request it is sent is recorded on `window.__calls` (method, path, body) and
 * answered, so the test asserts the exact request a pick leads to.
 */
import { createRoot } from 'react-dom/client';
import { AddToRegistrySheet } from '../../../../app/features/registries/add-to-registry-sheet.tsx';
import { ShareSheet } from '../../../../app/features/registries/share-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { itemPreview, ownedRegistry } from '../../../unit/app/support/registry-views.ts';
import { memberView, mintResponse, shareView, T0_MS } from '../../../unit/app/support/registry-sharing.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scene = params.get('scene') ?? 'add';

const connection = daemonConnection({ daemonId: 'alpha' });

const NAMES = [
  'Team skills',
  'Design system',
  'Data science',
  'Security',
  'Mobile',
  'Backend',
  'Frontend',
  'Infrastructure',
  'Research',
] as const;
const LETTERS = 'abcdefghi';
const registries = NAMES.map((name, at) =>
  ownedRegistry({ id: `cat_${LETTERS[at]?.repeat(22)}`, name }, { itemId: `itm_${'z'.repeat(22)}` }),
);
const source = { kind: 'skill', skill: '/home/k/.claude/skills/pdf-tools/SKILL.md' } as const;

const handlers: Parameters<typeof fakeClient>[0] = {
  'GET /v1/registries': () => ({ registries }),
  'GET /v1/registry-members': () => ({ members: [memberView()] }),
  'POST /v1/registry-shares': () => mintResponse({ share: shareView() }),
  ...Object.fromEntries(
    registries.flatMap(registry => [
      [`POST /v1/registries/${registry.id}/items/preview`, () => itemPreview({ registryId: registry.id })],
      [
        `POST /v1/registries/${registry.id}/items`,
        () => ({
          itemId: `itm_${'s'.repeat(22)}`,
          kind: 'skill',
          name: 'pdf-tools',
          itemVersion: 1,
          digest: itemPreview().digest,
        }),
      ],
    ]),
  ),
};
const fake = fakeClient(handlers);
(window as unknown as { __calls: typeof fake.calls }).__calls = fake.calls;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    scene === 'share' ? (
      <ShareSheet
        registry={registries[0] ?? ownedRegistry()}
        connection={connection}
        copyText={async () => undefined}
        createClient={fake.factory}
        now={() => T0_MS}
        onClose={() => undefined}
      />
    ) : (
      <AddToRegistrySheet
        connection={connection}
        createClient={fake.factory}
        label="pdf-tools"
        onClose={() => undefined}
        source={source}
      />
    ),
  );
