import { expect, test } from 'bun:test';
import * as api from '../../../../../app/features/settings/voice-engine-api.ts';
import { apiClientOver, type VoicePluginClient } from '../../../../../app/shell-voice.ts';
import { ELEVENLABS_PATH, ElevenLabsStatusSchema, ElevenLabsVoicesSchema } from '../../../../../contract/index.ts';
import { engineRoutes } from '../../../../../daemon/routes/engine.ts';
import { replyVoiceRoutes } from '../../../../../daemon/routes/reply-voice.ts';

/**
 * The settings screen's calls go through `shell-voice.ts`, which knows the plugin's routes by its OWN list. A route missing
 * from that list fails in the page ("no route of this plugin answers ...") and never reaches the machine: both Cancel
 * buttons and the ElevenLabs reads were dead that way, while every other test spoke to a stand-in that has no list.
 */
test('every engine and reply-voice route of the daemon is reached by the settings screen through the real client', async () => {
  const reached: string[] = [];
  const answers: Record<string, string> = {};
  const plugin = {
    call: async (route: string) => {
      reached.push(route);
      throw { status: 503, code: 'stand_in', message: 'reached the machine' };
    },
  } as unknown as VoicePluginClient;

  const client = apiClientOver(plugin);
  const calls: Record<string, (from: typeof client) => Promise<unknown>> = {
    ...api,
    // `elevenlabs-voice.tsx` asks these two itself.
    readElevenLabs: from => from.request(ELEVENLABS_PATH, ElevenLabsStatusSchema),
    readElevenLabsVoices: from => from.request(`${ELEVENLABS_PATH}/voices`, ElevenLabsVoicesSchema),
  };
  for (const [name, call] of Object.entries(calls)) {
    answers[name] = await call(client).then(
      () => 'answered',
      (error: Error) => error.message,
    );
  }
  expect(answers).toEqual(Object.fromEntries(Object.keys(calls).map(name => [name, 'reached the machine'])));

  const served = [
    ...Object.keys(engineRoutes({} as never)),
    ...Object.keys(replyVoiceRoutes({} as never, {} as never)),
  ];
  expect(reached.toSorted()).toEqual(served.toSorted());
});
