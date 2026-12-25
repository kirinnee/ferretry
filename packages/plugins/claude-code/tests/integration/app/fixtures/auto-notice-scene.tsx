/** Throwaway picture scene (not committed to any PR): the REAL DialogCard over made-up values. Cases: ?case=notice|answered. */
import { createRoot } from 'react-dom/client';
import { DialogCard } from '../../../../app/views/prompt-cards.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const NOTICE = {
  id: '0123456789abcdef',
  harness: 'claude-code',
  kind: 'other',
  title: "We're changing auto mode to no longer charge for classifier requests in Claude Code.",
  body: "However, this session isn't eligible because your requests go through api.example.test, which isn't compatible with this update. Auto mode works for now, and its classifier requests are billed as before. These classifier requests will end by February 16, 2027. After that, in sessions like this one, actions that need a check ask you first or don't run. Auto mode will need a Claude model. Otherwise, use another permission mode. To fix it and access the new version of auto mode, ask your gateway to implement: https://code.claude.com/docs/en/auto-mode-classifier-billing",
  options: [{ number: 1, label: 'Continue', grantsTrust: false }],
  selected: 1,
  escape: 'cancel',
} as const;

const client = { call: async () => ({ dialogId: NOTICE.id, cleared: true }) } as never;
createRoot(document.getElementById('root') as HTMLElement).render(
  <div data-scene-ready="" style={{ maxWidth: 760, margin: '0 auto', padding: 12 }}>
    <DialogCard agentName="Fern" client={client} dialog={NOTICE as never} ferret="f-demo" />
  </div>,
);
