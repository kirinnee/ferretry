/** Throwaway scene (never in the PR): the owner's own messages with pictures, over INVENTED words and pictures. */
import { useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = 'studio';
const only = params.get('only');

const SESSION = 'mvpicture-0001';
const STATE = `/home/owner/.ferretry/state/sessions/${SESSION}`;
const daemon = daemonConnection('daemon-picture');
const HEAD = '\n\nAttached files — open them from these paths:\n';
const file = (id: string, name: string, mime = 'image/png') => `- ${STATE}/attachments/${id}/${name} (${mime})`;
const T0 = Date.parse('2026-12-20T17:00:00.000Z');

const send = (n: number, message: string, ids: string[], extra: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: `send-${n}`,
  acceptedAt: new Date(T0 + n * 60_000).toISOString(),
  message,
  attachmentIds: ids,
  fate: 'delivered',
  path: 'direct',
  ...extra,
});
const landed = (n: number, record: LedgerSendRecord): TranscriptEntry => ({
  id: `send:${record.sendId}`,
  kind: 'user',
  text: record.message,
  at: T0 + n * 60_000,
  send: record,
});
const reply = (n: number, text: string): TranscriptEntry => ({ id: `a${n}`, kind: 'assistant', text, at: T0 + n * 60_000 + 20_000 });

const cases: Record<string, TranscriptEntry[]> = {
  one: [
    landed(1, send(1, `The Continue button is hidden on the phone${HEAD}${file('pic_a', 'onboarding.png')}`, ['pic_a'])),
    reply(1, 'Thanks, I can see the button is cut off.'),
  ],
  three: [
    landed(
      2,
      send(2, `Three screens, same problem${HEAD}${file('pic_a', 'one.png')}\n${file('pic_b', 'two.png')}\n${file('pic_c', 'three.png')}`, [
        'pic_a',
        'pic_b',
        'pic_c',
      ]),
    ),
    reply(2, 'Got all three.'),
  ],
  alone: [landed(3, send(3, `${HEAD}${file('pic_a', 'only-a-picture.png')}`, ['pic_a'])), reply(3, 'Looking at it now.')],
  pdf: [
    landed(4, send(4, `The report for the review${HEAD}${file('doc_a', 'quarterly-report.pdf', 'application/pdf')}`, ['doc_a'])),
    reply(4, 'Reading the report.'),
  ],
  gone: [
    landed(5, send(5, `This one was cleaned up${HEAD}${file('gone_a', 'old-screenshot.png')}`, ['gone_a'])),
    reply(5, 'That file can no longer be opened.'),
  ],
  answer: [
    landed(
      6,
      send(
        6,
        `The owner answered ^A2 (Pick a size): approve\nFine, this one.${HEAD}${file('pic_a', 'mock.png')}`,
        ['pic_a'],
      ),
    ),
    reply(6, 'Noted.'),
  ],
  way: [
    {
      id: 'send:send-7',
      kind: 'ledger',
      text: 'x',
      placement: 'chronological',
      ledger: send(7, `On its way, with a picture${HEAD}${file('pic_a', 'sending.png')}`, ['pic_a'], { fate: 'accepted' }),
    } as TranscriptEntry,
  ],
};

const png = (hue: number): Promise<Blob> => {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 400;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = `hsl(${hue} 70% 85%)`;
  g.fillRect(0, 0, 640, 400);
  g.fillStyle = `hsl(${hue} 60% 45%)`;
  g.fillRect(40, 60, 560, 70);
  g.fillRect(40, 160, 340, 40);
  g.fillStyle = `hsl(${hue} 70% 30%)`;
  g.fillRect(40, 320, 200, 50);
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob as Blob), 'image/png'));
};
const load = async (_d: unknown, scope: { attachmentId: string }): Promise<Blob> => {
  const id = scope.attachmentId;
  if (id.startsWith('gone')) throw new Error('404');
  if (id.startsWith('doc')) return new Blob(['%PDF-1.4'], { type: 'application/pdf' });
  return png(({ pic_a: 200, pic_b: 30, pic_c: 120 } as Record<string, number>)[id] ?? 260);
};

const source = { daemon, sessionId: SESSION, read: () => new Promise<never>(() => undefined) };
const style = document.createElement('style');
style.textContent = `html,body,#root{height:100%;margin:0}.scene{box-sizing:border-box;height:100%;display:flex;flex-direction:column}.scene .fy-transcript-shell{flex:1 1 auto;margin:0 auto;max-width:760px;padding:0 16px;width:100%;box-sizing:border-box}`;
document.head.append(style);

function Scene() {
  const entries = useMemo(() => (only === null ? Object.values(cases).flat() : (cases[only] ?? [])), []);
  return (
    <AttachmentGalleryProvider load={load as never}>
      <HandoffSourceProvider source={source}>
        <div className="scene bg-bg text-fg" data-scene-ready="">
          <Transcript agentName="Janella" daemonId={daemon.daemonId} entries={entries} onCancel={async () => true} onRetry={async () => true} onSubmit={async () => true} sessionId={SESSION} />
        </div>
      </HandoffSourceProvider>
    </AttachmentGalleryProvider>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
