/**
 * THROWAWAY (never merged), for the website: the REAL chat Transcript (and, for ?scene=sub, the REAL Composer) over MADE-UP rows.
 *   ?scene=talk   kai's chat: it sends to mika and nova, and their answers come back as ferret messages
 *   ?scene=sub    mika's own chat (a Codex ferret): the ask from kai, its work, its answer, and the composer
 *   ?theme=studio-light|studio-dark
 */
import { ReferenceSurfaceProvider, ScreenHrefProvider } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { InstantSchema } from '@ferretry/std';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { conversationEntries, type ChatLogRow } from '../../../../app/chat/conversation-rows.ts';
import { chatReferenceSurface } from '../../../../app/chat/reference-surface.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { logRow } from '../../../support/chat-log-rows.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('scene') ?? 'talk';
const DAEMON = 'daemon-site';
const IDS = { kai: 'mvsite01-0a1b2c3d', mika: 'mvsite02-3c9a41de', nova: 'mvsite03-77e0b5a2' } as const;
const SESSION = which === 'sub' ? IDS.mika : IDS.kai;

const fleet = {
  candidates: (Object.entries(IDS) as [string, string][]).map(([name, id]) => ({ id, name, status: 'working' })),
  folders: new Map<string, string>(),
};
const surface = chatReferenceSurface({
  daemonId: DAEMON,
  ferretId: SESSION,
  fleet: fleet as never,
  onNavigate: () => undefined,
});
const href = (daemon: string, _plugin: string, _screen: string, p?: Readonly<Record<string, string>>) =>
  `/d/${daemon}/ferrets/${p?.ferret ?? ''}/chat`;

const at = (m: number, s = 0) => InstantSchema.parse(`2026-10-29T10:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`);
let n = 0;
const next = () => (n += 1);
const say = (role: 'user' | 'assistant', t: string, m: number, s = 0): ChatLogRow => {
  const k = next();
  return logRow(k, role === 'user' ? 'user' : 'assistant-text', t, { at: at(m, s) });
};
/** A message from another ferret, as it reaches a transcript: the daemon's one-line banner, then the words. */
const peer = (from: keyof typeof IDS, kind: 'message' | 'reply', body: string, m: number, s = 0): ChatLogRow =>
  say('user', `[${kind} from ferret ${from} (session ${IDS[from]}) — not from the owner] To reply: fy send ${from} "<reply>"\n${body}`, m, s);
/** A shell call and what it printed. Claude Code writes a Bash object; Codex writes an exec string (and an exec_command object for the CLI). */
const shell = (tool: 'Bash' | 'exec' | 'exec_command', command: string, out: string, m: number, s = 0): ChatLogRow[] => {
  const call = next();
  const res = next();
  const input = tool === 'Bash' ? JSON.stringify({ command, description: 'Run a command' }) : tool === 'exec' ? 'cmd: ' + JSON.stringify(command) : JSON.stringify({ cmd: command });
  return [
    logRow(call, 'tool-call', input, { at: at(m, s), tool: { name: tool, id: 'call:' + call } }),
    logRow(res, 'tool-result', tool === 'exec' ? 'Script completed\nWall time 0.3 seconds\nOutput:\n' + out : out, { at: at(m, s + 2), tool: { name: '', id: 'call:' + call } }),
  ];
};
const patch = (text: string, out: string, m: number, s = 0): ChatLogRow[] => {
  const call = next();
  const res = next();
  return [
    logRow(call, 'tool-call', text, { at: at(m, s), tool: { name: 'apply_patch', id: 'call:' + call } }),
    logRow(res, 'tool-result', out, { at: at(m, s + 2), tool: { name: '', id: 'call:' + call } }),
  ];
};

const talk: readonly ChatLogRow[] = [
  say('user', 'Add CSV export to the invoice page. Have the tests written and reviewed too.', 1),
  say('assistant', 'I will split this up. Mika writes the tests, Nova reviews them, and I build the export itself.', 1, 20),
  ...shell('Bash', 'fy send mika "Write the tests for src/export/csv.ts: an empty file, quotes inside a field, and 10,000 rows. Reply when they pass."', 'delivered', 2),
  ...shell('Bash', 'fy send nova "Mika is writing the CSV export tests. When Mika says they are in, review them for gaps, not style."', 'delivered', 2, 20),
  say('assistant', 'Both are briefed. I will write the export while they work.', 2, 40),
  peer('mika', 'reply', 'Tests are in, 14 pass. Branch: kai/csv-export-tests.', 9),
  ...shell('Bash', 'fy send nova "Mika’s tests are in, on branch kai/csv-export-tests. Please review them now."', 'delivered', 9, 30),
  peer('nova', 'reply', 'Reviewed: 2 nits, no blockers. One case is missing: a quote inside a quoted field.', 12),
  say('assistant', 'Good. I will ask Mika to add that case, then merge.', 12, 30),
];

const talkshort: readonly ChatLogRow[] = [
  say('user', 'Add CSV export to the invoice page. Have the tests written and reviewed.', 1),
  say('assistant', 'Mika writes the tests, Nova reviews them.', 1, 20),
  ...shell('Bash', 'fy send mika "Write the tests for src/export/csv.ts. Reply when they pass."', 'delivered', 2),
  peer('mika', 'reply', 'Tests are in, 14 pass.', 9),
  ...shell('Bash', 'fy send nova "Mika’s tests are in. Please review them now."', 'delivered', 9, 30),
  peer('nova', 'reply', 'Reviewed: 2 nits, no blockers.', 12),
];

const sub: readonly ChatLogRow[] = [
  peer('kai', 'message', 'Write the tests for src/export/csv.ts: an empty file, quotes inside a field, and 10,000 rows. Reply when they pass.', 2, 5),
  say('assistant', 'On it. I will read the export first, then write the cases.', 2, 15),
  ...shell('exec', 'sed -n 1,60p src/export/csv.ts', 'export function toCsv(rows: Row[]): string {\n  return rows.map(row => row.map(quote).join(",")).join("\\n");\n}', 2, 20),
  ...patch(['*** Begin Patch', '*** Add File: tests/export/csv.test.ts', '+import { describe, expect, it } from "bun:test";', '+import { toCsv } from "../../src/export/csv";', '+', '+describe("toCsv", () => {', '+  it("writes an empty file as an empty string", () => {', '+    expect(toCsv([])).toBe("");', '+  });', '+});', '*** End Patch'].join('\n'), 'Success. Updated the following files:\nA tests/export/csv.test.ts', 6, 0),
  say('assistant', 'Fourteen cases written: empty file, quotes, commas, newlines, and a 10,000-row run.', 6, 10),
  ...shell('exec', 'bun test csv.test.ts', 'bun test v1.4\n\n14 pass\n 0 fail\nRan 14 tests across 1 file. [0.31s]', 9, 0),
  ...shell('exec_command', 'fy send kai "Tests are in, 14 pass. Branch: kai/csv-export-tests."', 'delivered', 9, 20),
  say('assistant', 'Sent to Kai. Waiting for the next ask.', 9, 40),
];

const entries = conversationEntries(which === 'sub' ? sub : which === 'talkshort' ? talkshort : talk);

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}
const client = { call: async () => ({}) } as unknown as PluginClient;
const api = { send: async () => ({ disposition: 'queued' }) as never };

const log = (
  <ReferenceSurfaceProvider surface={surface}>
    <Transcript agentName={which === 'sub' ? 'Mika' : 'Kai'} daemonId={DAEMON} entries={entries} sessionId={SESSION} />
  </ReferenceSurfaceProvider>
);

createRoot(document.getElementById('root') as HTMLElement).render(
  <ScreenHrefProvider href={href}>
    {which === 'sub' ? (
      <ConversationClientProvider client={client}>
        <main className="scene-sub flex h-full min-h-0 min-w-0 flex-col overflow-clip" data-session="mika">
          <div className="kt-chat-surface flex min-h-0 min-w-0 flex-1 flex-col" data-chat="" data-chat-width="balanced">
            <div className="fy-chat-log">
              <div className="fy-chat-log__messages" data-chat-messages="">{log}</div>
            </div>
            <div className="fy-chat-input" data-safe-bottom="" data-session-input="">
              <div className="fy-chat-input__column">
                <Composer api={api} compact={window.innerWidth < 560} daemon={daemonConnection(DAEMON)} draftStore={new DaemonDraftStore(new MemoryStorage())} ferretId={SESSION} />
              </div>
            </div>
          </div>
        </main>
      </ConversationClientProvider>
    ) : (
      <div className="scene-chat">{log}</div>
    )}
  </ScreenHrefProvider>,
);
