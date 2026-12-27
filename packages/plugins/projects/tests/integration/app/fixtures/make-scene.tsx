/** THROWAWAY (never in the PR): the REAL "Make this folder a project?" page over made-up data. */
import { createRoot } from 'react-dom/client';
import { LivingBackground } from '@ferretry/app/ui';
import { FolderMakeStep } from '../../../../app/features/folder-repos/folder-make-step.tsx';
import { CREATE_STEPS, createProgress } from '../../../../app/features/create-project/create-project-model.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const view = params.get('view') ?? 'one';
const anna = { id: 'github-1', login: 'anna' };
const push = (a = anna) => ({ ...a, reach: 'push' as const });
const gh = (name: string, extra: object = {}) => ({
  path: name,
  name,
  remote: `github.com/anna/${name}`,
  provider: 'github' as const,
  accounts: [push()],
  ...extra,
});
const ANSWERS: Record<string, object> = {
  one: { folder: '/home/anna/work/shop', repos: [gh('shop')], truncated: false, accountsNotAsked: 0 },
  several: {
    folder: '/home/anna/work/studio',
    repos: [gh('shop'), gh('web'), gh('notes', { project: { id: 'p9', name: 'notes' } })],
    truncated: false,
    accountsNotAsked: 0,
  },
  none: { folder: '/home/anna/work/sketches', repos: [], truncated: false, accountsNotAsked: 0 },
  cannot: {
    folder: '/home/anna/work/shop',
    repos: [gh('shop', { accounts: [{ ...anna, reach: 'unknown', cause: 'unreachable' }] })],
    truncated: false,
    accountsNotAsked: 0,
  },
  failed: { folder: '/home/anna/work/shop', repos: [gh('shop')], truncated: false, accountsNotAsked: 0 },
};
const answer = ANSWERS[view] ?? ANSWERS.one;
const client = { call: async () => answer } as never;
const kept = view === 'failed' ? { answer: answer as never, account: 'github-1' } : undefined;

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <div className="relative mx-auto flex min-h-[640px] max-w-2xl flex-col p-4">
        <FolderMakeStep
          client={client}
          folder={(answer as { folder: string }).folder}
          progress={createProgress('where', CREATE_STEPS)}
          onBack={() => undefined}
          onMake={() => undefined}
          onRelink={() => undefined}
          onSkipLink={() => undefined}
          busy={false}
          linkProblem={view === 'failed' ? 'GitHub did not answer. Nothing was added.' : undefined}
          kept={kept}
          onOpenProject={() => undefined}
        />
      </div>
    </div>,
  );
