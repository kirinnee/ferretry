import { createRoot } from 'react-dom/client';
import { OwnerReveal } from '../../../src/ui/owner-reveal.tsx';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      <OwnerReveal title="Work password" reveal={async () => 'synthetic-owner-password-42'} />
    </div>,
  );
