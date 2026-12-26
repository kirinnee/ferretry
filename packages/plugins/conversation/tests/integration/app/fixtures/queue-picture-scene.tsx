/** Throwaway scene (never in the PR): the queue page with pictures, over INVENTED words and pictures. */
import { createRoot } from 'react-dom/client';
import { QueuePageView } from '../../../../app/queue/queue-page.tsx';
import { outboxRowOf, queueRowOf } from '../../../../app/queue/queue-view.ts';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = 'studio';
const only = params.get('only') ?? 'picture';

const STATE = '/home/owner/.ferretry/state/sessions/s1';
const LIST = '\n\nAttached files — open them from these paths:\n';
const queued = (id: string, text: string, ids: string[]) =>
  queueRowOf('d1', 's1', 'Casen', {
    id,
    sender: 'human',
    text,
    state: 'queued',
    enqueuedAt: '2026-12-20T17:00:01.000Z',
    revision: 1,
    attachmentIds: ids,
  } as never);

const rows = {
  picture: [queued('q1', `The invented Continue button is hidden${LIST}- ${STATE}/attachments/pic_a/onboarding.png (image/png)`, ['pic_a'])],
  pdf: [queued('q1', `The report for the review${LIST}- ${STATE}/attachments/doc_a/quarterly-report.pdf (application/pdf)`, ['doc_a'])],
  first: [
    outboxRowOf('Casen', {
      id: 'o1',
      format: 1,
      daemonId: 'd1',
      ferretId: 's1',
      message: 'Sent from this phone, not yet on the machine',
      attachmentIds: ['pic_a'],
      uploaded: [{ id: 'pic_a', name: 'phone-shot.png', type: 'image/png' }],
      files: [],
      now: false,
      createdAt: '2026-12-20T17:00:05.000Z',
      seq: 1,
    } as never),
  ],
};

const png = (hue: number): Promise<Blob> => {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 400;
  const g = c.getContext('2d') as CanvasRenderingContext2D;
  g.fillStyle = `hsl(${hue} 70% 85%)`;
  g.fillRect(0, 0, 640, 400);
  g.fillStyle = `hsl(${hue} 60% 45%)`;
  g.fillRect(40, 60, 560, 70);
  g.fillRect(40, 160, 340, 40);
  return new Promise(resolve => c.toBlob(b => resolve(b as Blob), 'image/png'));
};
const load = async (_d: unknown, scope: { attachmentId: string }): Promise<Blob> =>
  scope.attachmentId.startsWith('doc') ? new Blob(['%PDF-1.4'], { type: 'application/pdf' }) : png(200);

createRoot(document.getElementById('root') as HTMLElement).render(
  <AttachmentGalleryProvider load={load as never}>
    <div className="mx-auto max-w-xl bg-bg p-4 text-fg" data-scene-ready="">
      <QueuePageView
        groups={[{ key: 'd1/s1', daemonId: 'd1', machine: 'Laptop', ferretId: 's1', ferret: 'Casen', rows: (rows as Record<string, never[]>)[only] ?? [] }]}
        handlers={{ edit: async () => undefined, cancel: async () => undefined }}
        loading={false}
        now={Date.parse('2026-12-20T17:03:00.000Z')}
        onOpenFerret={() => undefined}
        showMachine={false}
        title="Queue — Casen"
      />
    </div>
  </AttachmentGalleryProvider>,
);
