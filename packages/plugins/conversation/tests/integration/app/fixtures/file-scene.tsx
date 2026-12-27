/** THROWAWAY (bastian): a long message that comes through a file, and a helper card, in the real chat rows. Made-up words only. */
import { createRoot } from 'react-dom/client';
import { ScreenHrefProvider } from '@ferretry/app';
import { HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { PackCallRow } from '../../../../../packs/app/components/pack-call.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-dark';
const AT = Date.UTC(2026, 11, 26, 20, 0, 0);
const LONG = ['Status of the teapot lid work, written to a file because it is long.', '', '- The first run failed on the spout width.', '- The second run came back green after the handle notes moved.', '- Still open: the large lid, the label, and the shared notes file.', '', 'Please read both logs before we call this done, and tell me which of the open points you want first. I will keep working on the label until you answer, and I will not touch the large lid until the width check is repeated.'].join('\n');

const file: TranscriptEntry = {
  id: 'f1', kind: 'user', text: 'Read the file', at: AT,
  handoff: { kind: 'turn', name: 'turn-008', turn: 8, path: '/x/turns/turn-008.md' },
  send: { sendId: 'send-8', acceptedAt: '2026-12-26T20:00:00.000Z', message: 'x', attachmentIds: [], fate: 'delivered', turn: 8, from: 's-nadia', fromName: 'nadia', replyExpected: false },
} as unknown as TranscriptEntry;

const pack = {
  kind: 'new', runtime: 'claude-auto-work', model: 'claude-opus-5-5', effort: 'high', auto: false,
  brief: 'Review the teapot service for races.\n\nReport **findings**.',
  progress: { state: 'done', value: { outcome: 'started', id: 'mvnadia-1', name: 'nadia', runtime: 'claude-auto-work', model: 'claude-opus-5-5', decidedBy: 'you', attempts: [{ runtime: 'claude-auto-work', model: 'claude-opus-5-5', outcome: 'started', probe: 812 }] } },
};
const packEntry = {
  id: 'pack:k1', kind: 'tool', text: 'started a helper', at: AT,
  tools: [{ key: 'k1', use: { name: 'Bash', input: { command: 'fy new --auto "Review it"' } }, result: { text: '' } }],
  pack,
} as unknown as TranscriptEntry;

const source = { daemon: daemonConnection('d'), sessionId: 's1', read: async () => ({ name: 'turn-008', message: LONG, attachments: [] }) };

createRoot(document.getElementById('root') as HTMLElement).render(
  <ScreenHrefProvider href={() => '#'}>
    <AttachmentGalleryProvider load={async () => new Blob()}>
      <HandoffSourceProvider source={source as never}>
        <div className="fy-transcript-content" id="rows" style={{ margin: '0 auto', maxWidth: 760 }}>
          <TranscriptRow entry={file} />
          <PackCallRow entry={packEntry} pack={pack as never} rhythm={{ 'data-transcript-density': 'message' }} />
        </div>
      </HandoffSourceProvider>
    </AttachmentGalleryProvider>
  </ScreenHrefProvider>,
);
