/**
 * The browser entry for Settings › Secrets with the "In every terminal" switch, over FAKE data (no daemon): the REAL
 * `SecretsCard` with one secret off, one on and one with a long name. Values are never drawn (there is none here).
 *
 *   ?theme=<family>-<mode>   ?style=<style id>
 */
import { createRoot } from 'react-dom/client';
import { SecretsCard } from '../../../../app/features/secrets/secrets-card.tsx';
import { SecretListSchema } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const AT = '2026-12-01T10:00:00.000Z';
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      <SecretsCard
        list={SecretListSchema.parse({
          v: 1,
          health: 'ready',
          secrets: [
            { name: 'ANTHROPIC_API_KEY', createdAt: AT, updatedAt: AT },
            { name: 'GITHUB_TOKEN', createdAt: AT, updatedAt: '2026-12-05T10:00:00.000Z', everyTerminal: true },
            { name: 'A_VERY_LONG_SECRET_NAME_THAT_KEEPS_GOING_FOR_A_WHILE_TOKEN', createdAt: AT, updatedAt: AT },
          ],
          references: [],
        })}
        onPut={async () => undefined}
        onRemove={async () => undefined}
        onEveryTerminal={async () => undefined}
        onKeep={async () => undefined}
      />
    </div>,
  );
