import { createRoot } from 'react-dom/client';
import { NotCountedNotices, tellNotCounted } from '../../../src/notices/not-counted.tsx';
import { ThemePreferenceStore } from '../../../src/theme/preferences.ts';
import { memoryStore } from '../../../src/storage/records.ts';
import { startOnStudio } from '../../support/browser/studio-start.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const storage = memoryStore();
startOnStudio(storage);
new ThemePreferenceStore(storage).setMode(document.documentElement.dataset.theme?.endsWith('dark') ? 'dark' : 'light');
const n = Number(params.get('n') ?? '1');
const all = [
  { key: 'a', about: 'Pick a colour for the sign', by: { kind: 'device', name: 'Maya’s phone' }, kindOfAnswer: 'choice', answer: 'Red' },
  { key: 'b', about: 'Allow the deploy', why: 'changed' },
  { key: 'c', about: 'A short question', why: 'words' },
  { key: 'd', about: 'Pick a number', why: 'withdrawn' },
  { key: 'e', about: 'Remove the old folder', why: 'lost' },
] as const;
for (const each of all.slice(0, n)) tellNotCounted(each as never);
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div style={{ minHeight: '100vh', background: 'var(--bg)', color: 'var(--fg)' }}>
      <div data-fake-top-bar="" style={{ height: 48, borderBottom: '1px solid var(--border-strong)', padding: 12 }}>
        Top bar (stand-in)
      </div>
      <div style={{ padding: 16 }}>
        Chat (stand-in). The message box stays at the foot and is never covered by the line.
      </div>
      <NotCountedNotices />
    </div>,
  );
