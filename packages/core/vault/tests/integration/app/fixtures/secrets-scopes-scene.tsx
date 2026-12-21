/**
 * The browser entry for the Secrets card across scopes, over FAKE data (no daemon): the REAL `SecretsCard` with one name
 * on three layers (machine, project, ferret), so the layer pills, the "hides" notes and the Keep action can be drawn
 * at a phone and a laptop width.
 *
 *   ?theme=<family>-<mode>   ?style=<style id>
 */
import { createRoot } from 'react-dom/client';
import { SecretListSchema } from '../../../../contract/index.ts';
import { SecretsCard } from '../../../../app/features/secrets/secrets-card.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const at = { createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-05T10:00:00.000Z' };
const list = SecretListSchema.parse({
  v: 1,
  health: 'ready',
  references: [],
  secrets: [
    { name: 'STRIPE_KEY', ...at },
    {
      name: 'STRIPE_KEY',
      ...at,
      scope: 'project',
      scopeId: '3f1c9a52-7d0e-4c1e-9a55-0b7d2f6e8a10',
      hides: ['machine'],
    },
    {
      name: 'STRIPE_KEY',
      ...at,
      scope: 'ferret',
      scopeId: 'mxsr8551-b082bf57',
      hides: ['machine', 'project'],
    },
    { name: 'STAGING_KEY', ...at, scope: 'ferret', scopeId: 'mxsr8551-b082bf57', kept: true },
  ],
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      <SecretsCard
        list={list}
        onPut={() => undefined}
        onRemove={() => undefined}
        onKeep={() => undefined}
        onEveryTerminal={() => undefined}
        onReveal={async () => 'synthetic-secret-for-layout-only'}
      />
    </div>,
  );
