/**
 * THROWAWAY (pictures only, never in a PR): the REAL `PermissionCard` over made-up requests, one per `?card=<n>`.
 * Values are invented: file `notes.txt`, lines `first-made-up-line` ... and the daemon id `d1`.
 */
import { rawDialogText } from '@ferretry/core-ferrets/contract';
import { applyThemeAxes } from '../../../../../../app/src/theme/preferences.ts';
import { createRoot } from 'react-dom/client';
import { PermissionCard } from '../../../../app/views/prompt-cards.tsx';
import { PermissionRequestSchema, type PermissionRequest } from '../../../../contract/index.ts';
import { noteClientDaemon } from '../../../../../../app/src/connect/daemon-of.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
if (params.get('look') === 'paint') {
  const mode = (params.get('theme') ?? 'studio-light').endsWith('dark') ? 'dark' : 'light';
  applyThemeAxes(document.documentElement, { style: 'paint', palette: 'watercolour', mode, textScale: 'default' } as never, mode);
}

const client = { call: async () => ({ requestId: '', cleared: true }), subscribe: () => () => undefined };
noteClientDaemon(client, 'd1');

const CODEX_OPTIONS = [
  { number: 1, label: 'Yes, proceed', kind: 'allow' },
  { number: 2, label: 'Yes, and don’t ask again', kind: 'allow-always' },
  { number: 3, label: 'No', kind: 'deny' },
] as const;
const CLAUDE_OPTIONS = [
  { number: 1, label: 'Yes', kind: 'allow' },
  { number: 2, label: 'Yes, and don’t ask again for: echo *', kind: 'allow-always' },
  { number: 3, label: 'No', kind: 'deny' },
] as const;

const codex40 = ['Environment: local', '$ echo made-up-line-1 >> notes.txt', ...Array.from({ length: 39 }, (_, index) => `echo made-up-line-${index + 2} >> notes.txt`)];
const claudeLongRows = [
  'echo first-made-up-line >> notes.txt && echo second-made-up-line >> notes.txt &&',
  'echo third-made-up-line >> notes.txt && echo fourth-made-up-line >> notes.txt &&',
  'echo fifth-made-up-line >> notes.txt && echo sixth-made-up-line >> notes.txt &&',
  'echo seventh-made-up-line >> notes.txt && echo eighth-made-up-line >> notes.txt &&',
  'echo ninth-made-up-line >> notes.txt && echo tenth-made-up-line >> notes.txt &&',
  'echo eleventh-made-up-line >> notes.txt && echo twelfth-made-up-line >> notes.txt',
];

const THREE_LINES = 'echo ok   # note\necho two\necho three >> notes.txt';
const REQUESTS: Record<string, unknown> = {
  '1': {
    id: '0000000000000001',
    harness: 'codex',
    tool: 'Shell',
    action: 'run',
    detail: rawDialogText(['Environment: local', '$ echo first-made-up-line >> notes.txt', 'echo second-made-up-line >> notes.txt', 'echo third >> notes.txt']),
    question: 'Would you like to run the following command?',
    options: CODEX_OPTIONS,
    selected: 1,
  },
  '2': {
    id: '0000000000000002',
    harness: 'codex',
    tool: 'Shell',
    action: 'run',
    detail: rawDialogText(codex40),
    question: 'Would you like to run the following command?',
    options: CODEX_OPTIONS,
    selected: 1,
  },
  '3': {
    id: '0000000000000003',
    harness: 'codex',
    tool: 'Shell',
    action: 'run',
    what: 'echo made-up-text >> notes.txt',
    question: 'Would you like to run the following command?',
    options: CODEX_OPTIONS,
    selected: 1,
  },
  '4': {
    id: '0000000000000004',
    harness: 'claude-code',
    tool: 'Bash',
    action: 'run',
    detail: rawDialogText(claudeLongRows),
    question: 'Do you want to proceed?',
    options: CLAUDE_OPTIONS,
    selected: 1,
  },
  '5': {
    id: '0000000000000005',
    harness: 'claude-code',
    tool: 'Bash',
    action: 'run',
    what: 'echo made-up-text >> notes.txt',
    question: 'Do you want to proceed?',
    options: CLAUDE_OPTIONS,
    selected: 1,
  },
  '6': {
    id: '0000000000000006',
    harness: 'claude-code',
    tool: 'Bash',
    action: 'run',
    what: THREE_LINES,
    question: 'Do you want to proceed?',
    options: CLAUDE_OPTIONS,
    selected: 1,
  },
  '7': {
    id: '0000000000000007',
    harness: 'claude-code',
    tool: 'PowerShell command',
    action: 'other',
    question: 'Do you want to proceed?',
    options: [
      { number: 1, label: 'Yes', kind: 'allow' },
      { number: 2, label: 'Yes, and don’t ask again', kind: 'allow-always' },
      { number: 3, label: 'No', kind: 'deny' },
    ],
    selected: 1,
  },
};

const injected = (window as unknown as { __REQUEST__?: unknown }).__REQUEST__;
const raw = injected ?? REQUESTS[params.get('card') ?? '1'];
const request: PermissionRequest = PermissionRequestSchema.parse(raw);
const phone = window.innerWidth <= 600;
const root = document.getElementById('root');
if (root === null) throw new Error('the scene page has no #root');
createRoot(root).render(
  <div data-frame="" style={{ boxSizing: 'border-box', margin: phone ? 0 : '24px auto', maxWidth: 720, padding: phone ? 12 : 0 }}>
    <PermissionCard client={client as never} ferret="f1" agentName="Sam" request={request} />
  </div>,
);
