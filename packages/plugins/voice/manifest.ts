import { GatePort } from '@ferretry/core-gate/contract';
import { FerretsPort } from '@ferretry/core-ferrets/contract';
import { VaultPort } from '@ferretry/core-vault/contract';
import { definePlugin } from '@ferretry/kernel/manifest';
import {
  CLEANUP_PROVIDERS,
  ELEVENLABS_HOST,
  ELEVENLABS_SECRET_NAME,
  ENGINE_HOSTS,
  MODELS_STATE,
  REPLY_SPEND_STATE,
  REPLY_PACE_STATE,
  SPEEDUP_TESTS_STATE,
  VERIFIED_STATE,
  VOICE_CONFIG,
  VOICE_READ_MODELS,
  VoicePort,
} from './contract/index.ts';
import { ConversationPort } from '@ferretry/plugin-conversation/contract';
import { ConnectionsPort } from '@ferretry/plugin-connections/contract';
import { LoginsPort } from '@ferretry/plugin-logins/contract';
import { PlacementPort } from '@ferretry/plugin-terminals/contract';
import actions, { ui } from './manifest/generated/actions.ts';

/**
 * Voice (§2.3): talk instead of type. Recognition runs in the browser; the daemon's part is the one JSON exchange a
 * browser cannot perform (`POST /v1/stt/enhance`: a transcript repaired by a hosted chat model, spending a key only the
 * daemon holds, R626: no audio crosses the daemon; a person's act, since a ferret may not trigger a paid call unattended) and the speed-up keys' status and Test. Routes are today's mounts
 * (`stt.ts`, `speedups.ts`), descriptor fields copied exactly; the paths contain no replaced word, so they are kept.
 *
 * Keys are Vault secrets by NAME (`GROQ_API_KEY`, `CEREBRAS_API_KEY`, `JEV_API_KEY`), spent only through the Vault's
 * outbound holder (`authorizeFetch`, S162–S166); `voice.yaml` never holds one.
 *
 * This file is the hand-written shell: who the plugin is, what it needs and what it may reach. Its routes, socket, verbs,
 * panels and settings tabs are `manifest/actions/NN-<feature>.actions.ts`, merged by the generator in file-name order.
 */
export default definePlugin({
  id: 'voice',
  title: 'Voice',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command'],
  words: [{ word: 'dictate', means: 'speak a message', insteadOf: ['STT'] }],

  // The voice host (`voice-host`, the one child process that holds every engine) and the programs it runs on its threads (the
  // speech, reply and google engines, and the bulk lane that hashes and writes model files): `fyd --check` starts each, so a
  // binary without one is seen at once.
  workers: ['speech', 'reply', 'google', 'opus', 'speaker', 'bulk', 'voice-host'],
  // `fyd --check` loads the native speech engine (once Install has fetched it) from this binary: the `voice` line.
  selftest: ['voice'],

  // Gate to record the messages the stream sends; Ferrets to say which ferret a name means (as a typed send does).
  needs: { vault: VaultPort, gate: GatePort, ferrets: FerretsPort },
  // Conversation is optional: Read aloud is drawn in its transcript, and with Conversation off there is no transcript.
  // Connections is optional: voice mode reads its read-only link mode (a slow link keeps speech on the phone); without it, normal.
  // Terminals is optional: it makes the voice host's slice below the ferrets' one ready; without it the host starts as any child.
  uses: { logins: LoginsPort, conversation: ConversationPort, connections: ConnectionsPort, placement: PlacementPort },
  provides: { voice: VoicePort },

  actions: { ...actions },

  ui: { ...ui },

  data: {
    state: [SPEEDUP_TESTS_STATE, MODELS_STATE, REPLY_SPEND_STATE, REPLY_PACE_STATE, VERIFIED_STATE],
    config: [VOICE_CONFIG],
    readModels: [...VOICE_READ_MODELS],
  },

  // First run, this DEVICE's half (r10 O15): Voice (the engine cards), then Speed-ups (the keys this browser holds), which
  // draws only after a local engine was picked. Both configure the browser, so each is asked once per device.
  onboarding: [
    { id: 'voice', title: 'Voice', order: 3, side: 'client', stepHost: true, asked: false },
    { id: 'speedups', title: 'Speed-ups', order: 4, side: 'client', stepHost: true, asked: false },
    // New machine setup, this MACHINE's half (B5-23, B5-26): its speech engine and reply voice, a test of each, optional and skippable.
    {
      id: 'machine',
      title: 'Voice on this machine',
      order: 70,
      side: 'daemon',
      group: 'Voice',
      stepHost: true,
    },
  ],

  // What a ferret is told about voice mode (`instructions/voice.md`): Voice's own words, so with Voice off a ferret is told
  // nothing of `<voice>` lines. A lead is who the person talks to (a helper reports to its lead), and no harness is named so
  // Claude and Codex both read it. The grammar it teaches is Conversation's `<voice>` tag (`contract/voice-tag.ts`).
  instructions: [{ id: 'voice', text: 'instructions/voice.md', when: { role: 'lead' } }],

  permissions: {
    // Every speech engine runs in ONE child process of the daemon's own executable (`voice-host`), so a fault in a native
    // library, or running out of memory, ends that child and not the daemon (docs/voice/host.md).
    spawn: ['$daemon'],
    // That child starts in `<product>_fleet-voice.slice`, so its memory is counted, and ends, there (docs/ferret-limits.md § Voice).
    slices: ['voice'],
    // Keys ride only on requests the Vault's outbound holder builds; the hosts are the provider table's.
    network: [
      CLEANUP_PROVIDERS.groq.host,
      CLEANUP_PROVIDERS.cerebras.host,
      'api.typesafe.ai',
      ELEVENLABS_HOST,
      ...ENGINE_HOSTS,
    ],
    secrets: ['GROQ_API_KEY', 'CEREBRAS_API_KEY', 'JEV_API_KEY', ELEVENLABS_SECRET_NAME],
    // Only `diskFreeBytes`: Install asks how much room the models folder has before it downloads 700 MB.
    hostFacts: true,
  },
});
