import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { CarrierPreferenceSelector } from '../../../../app/features/carrier/carrier-preference-selector.tsx';
import { directNote } from '../../../../app/lib/direct-address.ts';
const q = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = q.get('theme') ?? 'studio-light';
function One({ legend, secure, start }: { legend: string; secure: boolean; start: 'default' | 'direct' }) {
  const [value, set] = useState<any>(start);
  return (
    <section className="kt-panel p-panel">
      <CarrierPreferenceSelector legend={legend} value={value} onChange={set}
        availability={{ webrtc: true, tunnelPublished: true, directNote: directNote(['http://192.168.1.20:7431'], secure) }} />
    </section>
  );
}
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto flex max-w-[860px] flex-col gap-4 p-4" data-scene-ready="">
      <One legend="Page from the machine itself" secure={false} start="direct" />
      <One legend="Page from the web (https)" secure={true} start="default" />
    </div>,
  );
