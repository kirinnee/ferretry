/**
 * The Requests window of the app over one made-up request that takes a value: `?window=word|password|four|code|paste|many|login`, and `?strange=1` for a
 * warning above the box. The window, the row of answers and the cards are the real ones; the machine behind them is a recorder.
 */
import { openRequest, useRegisterRequestKind } from '@ferretry/app';
import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RequestsHost } from '../../../../asks/app/features/requests/requests-host.tsx';
import { inputCard } from '../../../app/features/input/request-kind.tsx';
import type { InputRequest } from '../../../contract/index.ts';
import { pageRequest, pasteRequest, recordingClient, terminalRequest } from '../../support/app/input-fixtures.ts';

const SITE = 'https://accounts.garden.example';
const MACHINE = 'garden';
const PLAIN = { level: 'red', reason: 'Not secret: the ferret can see this value.' };
const STRANGE = {
  level: 'amber',
  reason: 'Something on the page lies over the field, so this may not go where it looks.',
};
/** Eight minutes to go, as a real one has. */
const SOON = new Date(Date.now() + 8 * 60_000).toISOString();
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'paint-light';
document.documentElement.dataset.style = params.get('style') ?? 'paint';

/** The page of the picture, and where its four fields stand. */
const PAGE = { w: 1280, h: 800 };
const boxAt = (at: number) => ({ x: 440, y: 230 + at * 90, w: 400, h: 48 });

const pageWith = (
  labels: readonly (readonly [id: string, label: string, sensitivity: string])[],
  patch: Record<string, unknown> = {},
): InputRequest =>
  pageRequest({
    prompt: 'The garden plan needs it to go on',
    pictured: true,
    fields: labels.map(([id, label, sensitivity]) => ({ id, label, sensitivity })),
    sensitivity: labels[0]?.[2],
    risk: labels.some(([, , sensitivity]) => sensitivity === 'plain')
      ? PLAIN
      : { level: 'green', reason: 'The page hides what is typed.' },
    observed: {
      kind: 'page',
      pageId: 'p1',
      origin: SITE,
      secure: true,
      navigationId: 'n1',
      fields: labels.map(([id], at) => ({
        fieldId: id,
        frameOrigin: SITE,
        frameId: 'f1',
        backendNodeId: 5 + at,
        field: { tag: 'input', type: 'text' },
        box: boxAt(at),
        visible: true,
      })),
    },
    ...patch,
  });

const KINDS: Readonly<Record<string, () => InputRequest>> = {
  word: () => pageWith([['value', 'Name of the garden', 'plain']]),
  password: () => pageWith([['value', 'Password', 'secret']]),
  four: () =>
    pageWith([
      ['a', 'First name', 'plain'],
      ['b', 'Street', 'plain'],
      ['c', 'Town', 'plain'],
      ['d', 'Password', 'secret'],
    ]),
  code: () => pageWith([['value', 'Code', 'code']]),
  sudo: () => terminalRequest(),
  paste: () => pasteRequest({ target: { kind: 'secret', key: 'GARDEN_KEY', scope: 'project' } }),
  many: () =>
    terminalRequest({
      target: {
        kind: 'secrets',
        key: 'set',
        rows: ['ROSE', 'TULIP', 'DAISY', 'FERN', 'MOSS'].map(name => ({
          id: name.toLowerCase(),
          kind: 'secret',
          name: `GARDEN_${name}_KEY`,
          why: 'opens its shed',
        })),
      },
      observed: {
        kind: 'secrets',
        rows: ['ROSE', 'TULIP', 'DAISY', 'FERN', 'MOSS'].map(name => ({
          id: name.toLowerCase(),
          name: `GARDEN_${name}_KEY`,
          exists: false,
        })),
      },
    }),
  login: () =>
    terminalRequest({
      target: { kind: 'sign-in', key: 'run' },
      observed: undefined,
      fields: [
        { id: 'username', label: 'Username', sensitivity: 'plain' },
        { id: 'password', label: 'Password', sensitivity: 'secret' },
      ],
      signIn: { start: SITE, mode: 'steps', phase: 'ask', steps: [{ origin: SITE, kind: 'login', state: 'now' }] },
    }),
};

/** A page of a made-up site, drawn here: a picture like the machine's own. */
function picture(): string {
  const canvas = document.createElement('canvas');
  canvas.width = PAGE.w;
  canvas.height = PAGE.h;
  const ink = canvas.getContext('2d');
  if (ink === null) return '';
  ink.fillStyle = '#eef3ea';
  ink.fillRect(0, 0, PAGE.w, PAGE.h);
  ink.fillStyle = '#26402b';
  ink.font = '36px sans-serif';
  ink.fillText('The garden plan', 440, 150);
  for (const at of [0, 1, 2, 3]) {
    const box = boxAt(at);
    ink.fillStyle = '#ffffff';
    ink.fillRect(box.x, box.y, box.w, box.h);
    ink.strokeRect(box.x, box.y, box.w, box.h);
  }
  return canvas.toDataURL('image/png').split(',')[1] ?? '';
}

function ValueWindow() {
  const [request, setRequest] = useState(() => {
    const made = { ...(KINDS[params.get('window') ?? ''] ?? KINDS.word)?.(), expiresAt: SOON } as InputRequest;
    return params.get('strange') === '1' ? ({ ...made, risks: [STRANGE] } as InputRequest) : made;
  });
  const rig = useMemo(
    () =>
      recordingClient(async route =>
        route.endsWith('/shot')
          ? { pngBase64: picture(), clip: { x: 0, y: 0, ...PAGE } }
          : { id: request.id, deliveryId: crypto.randomUUID(), state: 'delivered', submitted: false },
      ),
    [request.id],
  );
  // The test reads what a press sent.
  (window as unknown as { __calls: unknown[] }).__calls = rig.calls;
  const kind = useMemo(() => ({ list: async () => [inputCard(rig.client as never, request, 'Tal')] }), [rig, request]);
  useRegisterRequestKind(MACHINE, 'value', kind);
  useEffect(() => {
    openRequest({ daemon: MACHINE, ask: 'A7' });
    // The test makes a warning come while the card stands open.
    (window as unknown as { __warn: () => void }).__warn = () =>
      setRequest(now => ({ ...now, risks: [STRANGE] }) as InputRequest);
  }, []);
  return <RequestsHost client={{} as never} daemon={MACHINE} />;
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<ValueWindow />);
