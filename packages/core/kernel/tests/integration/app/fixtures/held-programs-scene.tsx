/** THROWAWAY scene: the held-change card with the hold-on-programs sentences. ?theme=<family>-<mode>&view=new|long|hooks */
import { createRoot } from 'react-dom/client';
import { HeldChangeCard } from '../../../../app/config-files/held-change-request.tsx';
import { recordingClient } from '../../../support/app-client.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'new';
const LONG_CMD = `npx -y notes-helper --workspace /srv/projects/ferretry/docs --index /var/cache/notes/index --token-file ${'x'.repeat(40)}`;
const pendings = {
  new: {
    path: 'mcp/notes.yaml',
    etag: 'e1',
    changes: ['a new MCP server will start `npx -y notes-helper --port 4000` with API_TOKEN, REGION set in its environment (values in the file) in ferrets that use it'],
    ask: 'A7',
    madeByLine: 'Made by the ferret :wren (named by its session credential).',
  },
  long: {
    path: 'mcp/notes.yaml',
    etag: 'e2',
    changes: [
      `a changed MCP server will start \`${LONG_CMD.slice(0, 159)}…\` (cut, the whole command is in the file) with A, B, C, D, E, F and 3 more set in its environment (values in the file), no longer setting REGION in every ferret on this machine`,
      'This change could not be checked, so it waits for the owner.',
      'A program or address in mcp/some-very-long-file-name-for-a-notes-helper-server.yaml could not be shown safely; see the file.',
    ],
    ask: 'A8',
    madeByLine: 'Made by the ferret :wren (named by its session credential).',
  },
  hooks: {
    path: 'claude-code/hooks/guard.yaml',
    etag: 'e3',
    changes: [
      'a changed Claude Code hook will run on Stop: `echo done` and removes hooks (one of them may be a safety check) on PreToolUse',
      'a new Claude Code hook will run on Stop: a hook of a kind this machine does not know',
    ],
    ask: 'A9',
    madeByLine: 'Made by the ferret :wren (named by its session credential).',
  },
} as const;
const recorded = recordingClient(() => ({}));
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
createRoot(root).render(
  <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4" data-scene-ready="">
    <HeldChangeCard
      client={recorded.client}
      pending={pendings[view as keyof typeof pendings] as never}
      onDone={() => undefined}
      onRefresh={() => undefined}
    />
  </div>,
);
