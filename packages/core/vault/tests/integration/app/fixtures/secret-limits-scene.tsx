/**
 * The browser entry for the Secrets card with per-secret limits, over FAKE data (no daemon): the REAL `SecretsSurface`
 * over a recording client. One secret is limited to a host and a program; one has none and a suggested host.
 *
 *   ?theme=<family>-<mode>   ?style=<style id>
 */
import { createRoot } from 'react-dom/client';
import { SecretsSurface } from '../../../../app/features/secrets/secrets-surface.tsx';
import { recordingClient } from '../../../support/app/input-fixtures.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';

const AT = '2026-11-10T00:00:00.000Z';
const { client } = recordingClient(async route => {
  if (route === 'GET /v1/secrets')
    return {
      v: 1,
      health: 'ready',
      secrets: [
        { name: 'GROQ_API_KEY', createdAt: AT, updatedAt: AT },
        { name: 'DEPLOY_TOKEN', createdAt: AT, updatedAt: AT },
      ],
      references: [],
      limits: [
        {
          name: 'GROQ_API_KEY',
          hosts: ['api.groq.com'],
          programs: ['curl'],
          suggestedHosts: [],
          held: ['this secret: hosts evil.example added to the limit'],
        },
        { name: 'DEPLOY_TOKEN', hosts: [], programs: [], suggestedHosts: ['api.github.com'] },
      ],
    };
  return {};
});

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      <SecretsSurface client={client as never} />
    </div>,
  );
