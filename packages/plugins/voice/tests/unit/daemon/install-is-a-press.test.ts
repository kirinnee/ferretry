import { expect, test } from 'bun:test';
import { engineRoutes } from '../../../daemon/routes/engine.ts';
import { replyVoiceRoutes } from '../../../daemon/routes/reply-voice.ts';

test('Install is a press, said before the install begins: its proof loads the models; reading the state is none', async () => {
  const order: string[] = [];
  const parts = {
    view: async () => ({ state: 'ready' }),
    install: async () => {
      order.push('install');
      return { state: 'installing' };
    },
  } as never;
  const call = { request: new Request('http://box.test/'), params: new Map() } as never;
  const pressed = () => void order.push('pressed');
  const speech = engineRoutes(parts, pressed);
  const reply = replyVoiceRoutes(parts, {} as never, pressed);
  await speech['GET /v1/voice/engine'](call);
  await reply['GET /v1/voice/reply-voice'](call);
  expect(order).toEqual([]);
  expect((await speech['POST /v1/voice/engine/install'](call)).status).toBe(202);
  expect((await reply['POST /v1/voice/reply-voice/install'](call)).status).toBe(202);
  expect(order).toEqual(['pressed', 'install', 'pressed', 'install']);
});
