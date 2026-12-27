/** Throwaway scene: Express's last page ("Ready") over a made-up machine, with the GitHub row second. */
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@ferretry/app/testing/router';
import { ExpressFlow } from '../../../../app/features/express/express-flow.tsx';
import { helloMachine } from '../../../fixtures/express-machine.ts';

document.documentElement.dataset.theme = new URLSearchParams(window.location.search).get('theme') ?? 'studio-light';
sessionStorage.setItem(
  'fy:onboarding:express:',
  JSON.stringify({ at: 'ready', have: 'deepseek', tool: 'claude-code', login: 'deepseek', secret: 'DEEPSEEK_API_KEY' }),
);
const fake = helloMachine();
createRoot(document.getElementById('root') as HTMLElement).render(
  <RouterProvider>
    <ExpressFlow
      client={{ ...fake.client, subscribe: fake.client.subscribe ?? (() => () => undefined) }}
      machine="Studio"
      onAdvanced={() => undefined}
      onSkip={() => undefined}
      onDone={() => undefined}
    />
  </RouterProvider>,
);
