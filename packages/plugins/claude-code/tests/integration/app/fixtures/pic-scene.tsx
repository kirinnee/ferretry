import { createRoot } from 'react-dom/client';
import '../../../../../../core/ferrets/app/features/info/info.css';
import { InfoRow, InfoSection } from '../../../../../../core/ferrets/app/features/info/info-parts.tsx';
import { PermissionCard } from '../../../../app/views/prompt-cards.tsx';
import type { PermissionRequest } from '../../../../contract/index.ts';

const params = new URLSearchParams(location.search);
const mode = params.get('theme') === 'paint-dark' ? 'dark' : 'light';
Object.assign(document.documentElement.dataset, { style: 'paint', palette: 'watercolour', mode, theme: `watercolour-${mode}` });
const request = {
  id: '0123456789abcdef',
  harness: 'acp:ferretry-strict',
  tool: 'bash',
  action: 'run',
  what: 'cd ~/work/garden && cp ../seeds/list.md docs/seeds.md',
  detail: 'Copies the seed list into the garden\n\nIt writes outside the ferret’s own folder.',
  question: 'Allow this?',
  options: [
    { number: 1, label: 'Allow once', kind: 'allow' },
    { number: 2, label: 'Allow in garden for this chat\nWriting in /home/sam/work/garden only', kind: 'allow-always' },
    { number: 3, label: 'Reject', kind: 'deny' },
  ],
  selected: 1,
} as PermissionRequest;
const client = { daemon: 'd', request: async () => ({}) } as never;
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto grid max-w-3xl gap-6 p-4">
    <PermissionCard agentName="Willow" client={client} ferret="f1" request={request} />
    <InfoSection>
      <InfoRow label="Project">seeds</InfoRow>
      <InfoRow label="Folder" mono>
        /home/sam/work/seeds
      </InfoRow>
      <InfoRow label="May write in">
        garden, for this chat
        <button className="fy-info-inline-action" type="button">
          Take back
        </button>
      </InfoRow>
    </InfoSection>
  </main>,
);
