/** THROWAWAY (website pictures): the REAL SecretsCard over a made-up list (names and dates only, as the real list sends). */
import { createRoot } from 'react-dom/client';
import { SecretsCard } from '../../../../app/features/secrets/secrets-card.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const at = (d: string) => `2026-12-${d}T10:00:00.000Z` as never;
const list = {
  v: 1,
  health: 'ready',
  secrets: [
    { name: 'STRIPE_KEY', createdAt: at('04'), updatedAt: at('04'), scope: 'project', scopeId: 'shop' },
    { name: 'GITHUB_TOKEN', createdAt: at('02'), updatedAt: at('11'), scope: 'project', scopeId: 'shop' },
    { name: 'DEPLOY_KEY', createdAt: at('09'), updatedAt: at('09'), scope: 'project', scopeId: 'site' },
    { name: 'SMTP_PASSWORD', createdAt: at('15'), updatedAt: at('15'), scope: 'ferret', scopeId: 'kai4x9' },
  ],
  references: [],
} as never;
const noop = async () => undefined;
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div style={{ padding: 12 }}>
    <SecretsCard list={list} onPut={noop} onRemove={noop} onKeep={noop} onEveryTerminal={noop} />
  </div>,
);
