/**
 * The background jobs section and its Stop ask over fake data (the REAL section, shared Dialog and stylesheets).
 *
 *   ?theme=<family>-<mode>
 *
 * Three jobs: `build` (a ferret is attached), `tests` (a person started it, nobody waits) and `lint` (finished).
 */
import { createRoot } from 'react-dom/client';
import { JobsSection } from '../../../../app/features/workspace/jobs-section.tsx';
import { daemonConnection, daemonSessionScope } from '../../../../app/shell.ts';
import '../../../../app/features/workspace/processes.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const base = {
  sessionId: 'kit',
  cwd: '/work',
  startedAt: '2026-12-18T00:00:00.000Z',
  startedBy: { by: 'person' },
  outputBytes: 0,
  attachments: 0,
};
const jobs = [
  { ...base, id: 'aaaaaaaaaaa1', name: 'build', command: 'bun run build --watch', state: 'running', attachments: 1 },
  { ...base, id: 'aaaaaaaaaaa2', name: 'tests', command: 'bun test packages/app', state: 'running' },
  { ...base, id: 'aaaaaaaaaaa3', name: 'lint', command: 'bun run lint', state: 'exited', exitCode: 0 },
];
const client = {
  call: async (route: string) => {
    if (route.endsWith('/stop')) return jobs[0];
    return {
      sessionId: 'kit',
      jobs,
      limits: { runningPerFerret: 8, runningGlobal: 48, running: 2, retentionDays: 7, retainedFinishedPerFerret: 50 },
    };
  },
};

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div style={{ padding: 8 }}>
      <JobsSection
        client={client as never}
        now={() => Date.parse('2026-12-18T00:05:00.000Z')}
        pollMs={600_000}
        scope={daemonSessionScope(daemonConnection('shot'), 'kit')}
      />
    </div>,
  );
