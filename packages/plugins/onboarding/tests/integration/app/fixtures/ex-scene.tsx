/** THROWAWAY (never in the PR): the REAL Express last page with the "Connect GitHub" row, made-up names. */
import { LivingBackground } from '@ferretry/app/ui';
import { createRoot } from 'react-dom/client';
import { ReadyPage } from '../../../../app/features/express/pages.tsx';
import '../../../../app/features/express/express.css';
import '../../../../app/features/setup-flow/flow.css';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const have = { id: 'claude', name: 'Claude', preset: 'anthropic-api-key', keyOf: 'Claude', keyPage: 'https://example.test/keys', tools: ['claude-code'] } as never;
const offer = (id: string, title: string, line: string) => ({ id, title, line, onPress: () => undefined });
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <ReadyPage
        have={have}
        tasks={[]}
        problem={undefined}
        answer="Hello Anna! I am ready to work in shop. What should we do first?"
        ferret="Pebble"
        offers={[
          offer('name', 'Saved as claude-anna', 'Claude Code. Give it your own name.'),
          offer('permissions', 'How much may ferrets do alone?', 'Ask before each change'),
          offer('import', 'Bring your setup over', 'Instructions, skills and settings you already use'),
          offer('github', 'Connect GitHub', 'So your ferrets can push and open pull requests'),
        ]}
        onBack={() => undefined}
        onRetry={() => undefined}
        onStart={() => undefined}
        onMore={() => undefined}
      />
    </div>,
  );
