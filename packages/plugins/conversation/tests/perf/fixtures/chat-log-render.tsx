import { useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ConversationHistory } from '../../../app/chat/conversation-history.ts';
import { ConversationProjection } from '../../../app/chat/conversation-projection.ts';
import { Transcript } from '../../../app/chat/transcript.tsx';

const began = performance.now();
const initialRows = Number(new URLSearchParams(window.location.search).get('rows') ?? 20_000);
const first = Array.from({ length: initialRows }, (_, seq) => ({
  id: `invented:${seq}`,
  version: { epoch: 1, seq },
  kind: seq % 2 ? 'assistant-text' : 'user',
  text: `Invented conversation message ${seq}. Alpha beta gamma.`,
}));
let windowRows = first.slice(-500);
let seq = first.length;
const history = new ConversationHistory({
  page: async () => {
    throw new Error('Unexpected page read');
  },
});
const projection = new ConversationProjection();
const accept = (rows: typeof first, head: number) =>
  history.accept({
    id: 'conversation:invented',
    generation: 0,
    status: 'live',
    value: rows,
    version: { epoch: 1, seq: head },
    asOf: 0,
    more: false,
    gaps: [],
  });
accept(first, seq - 1);
let openingMs = 0;
let openingBottom = false;
let committed: (() => void) | undefined;
let target = first.length;
const arrivals: number[] = [];
const latency: number[] = [];
const work: number[] = [];
let update: (() => void) | undefined;

const bottom = () => {
  const element = document.querySelector<HTMLElement>('.fy-transcript');
  return element !== null && element.scrollHeight - element.scrollTop - element.clientHeight < 4;
};
const painted = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

async function stream(count = 150, rate = 50) {
  const tasks: number[] = [];
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) tasks.push(entry.duration);
  });
  observer.observe({ type: 'longtask' });
  const started = performance.now();
  target = seq + count;
  const source = `let n=0;const tick=setInterval(()=>{postMessage({n:++n,at:performance.timeOrigin+performance.now()});if(n===${count})clearInterval(tick)},${1000 / rate});`;
  const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  const worker = new Worker(url);
  try {
    await new Promise<void>(resolve => {
      committed = resolve;
      worker.onmessage = (event: MessageEvent<{ at: number }>) => {
        const workBegan = performance.now();
        arrivals.push(event.data.at);
        windowRows = [
          ...windowRows.slice(-499),
          {
            id: `invented:${seq}`,
            version: { epoch: 1, seq },
            kind: seq % 2 ? 'assistant-text' : 'user',
            text: `Invented live message ${seq}.`,
          },
        ];
        accept(windowRows, seq++);
        // Device Sync consumers use useSyncExternalStore: their notifications commit synchronously.
        // Keep this DOM counter on that path rather than measuring useState's background scheduling.
        flushSync(() => update?.());
        work.push(performance.now() - workBegan);
      };
    });
    await painted();
    tasks.push(...observer.takeRecords().map(entry => entry.duration));
    return {
      openingMs,
      rows: history.get().rows.length,
      elapsedMs: performance.now() - started,
      targetRate: rate,
      updateP95Ms: latency.sort((a, b) => a - b)[Math.floor(latency.length * 0.95)],
      updateMaxMs: Math.max(0, ...latency),
      workP95Ms: work.sort((a, b) => a - b)[Math.floor(work.length * 0.95)],
      longTasks: tasks.length,
      totalLongTaskMs: tasks.reduce((a, b) => a + b, 0),
      maxLongTaskMs: Math.max(0, ...tasks),
      bottom: bottom(),
      openingBottom,
      scroll: (() => {
        const element = document.querySelector<HTMLElement>('.fy-transcript');
        return { top: element?.scrollTop, height: element?.scrollHeight, client: element?.clientHeight };
      })(),
      drawnRows: document.querySelectorAll('[data-transcript-kind]').length,
    };
  } finally {
    observer.disconnect();
    worker.terminate();
    URL.revokeObjectURL(url);
    committed = undefined;
  }
}

Object.assign(window, { chatStress: { ready: false, stream, opening: () => openingMs } });
function Scene() {
  const [entries, setEntries] = useState(() => projection.project(history.get().rows));
  update = () => setEntries(projection.project(history.get().rows));
  useLayoutEffect(() => {
    const now = performance.timeOrigin + performance.now();
    for (const at of arrivals.splice(0)) latency.push(now - at);
    if (openingMs === 0)
      void painted().then(() => {
        openingMs = performance.now() - began;
        openingBottom = bottom();
        Object.assign(window, { chatStress: { ready: true, stream, opening: () => openingMs } });
      });
    if (entries.length >= target) committed?.();
  }, [entries]);
  return (
    <div className="scene-chat">
      <Transcript
        agentName="Invented Ferret"
        daemonId="invented-daemon"
        entries={entries}
        sessionId="invented-ferret"
      />
    </div>
  );
}
createRoot(document.getElementById('root') as HTMLElement).render(<Scene />);
