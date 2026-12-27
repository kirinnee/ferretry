/** Throwaway: StatusPlans over made-up data, for pictures. ?theme=studio-dark|studio-light &view=weighed|unknown */
import { StatusPlans, type StatusKindView } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const view = params.get('view') ?? 'weighed';

const claude: StatusKindView =
  view === 'unknown'
    ? {
        id: 'claude',
        label: 'Claude',
        percent: 50,
        leftOut: [],
        how: { words: 'Counted as equal: the plan of quay is not known.', onPage: true },
      }
    : {
        id: 'claude',
        label: 'Claude',
        percent: 25,
        leftOut: [],
        how: { words: 'Weighed by plan size: Ultra 10, Pro 1.', onPage: false },
      };
const kinds: StatusKindView[] = [
  claude,
  {
    id: 'chatgpt',
    label: 'ChatGPT (Codex)',
    percent: 56,
    leftOut: [],
    how: { words: 'Counted as equal: OpenAI does not say how big each plan is.', onPage: false },
  },
  { id: 'glm', label: 'GLM', percent: 88, leftOut: [] },
];
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-scene-ready="">
    <StatusPlans kinds={kinds} />
  </div>,
);
