import { defineConfig } from '@ferretry/kernel/contract';
import { NonEmptyStringSchema } from '@ferretry/std';
import { z } from 'zod';
import { VoiceMachineEngineSchema } from './engine.ts';
import {
  ELEVENLABS_DEFAULT_DAILY_CHARS,
  ELEVENLABS_DEFAULT_MODEL,
  ELEVENLABS_MAX_DAILY_CHARS,
  ELEVENLABS_HELD_CHANGE,
  ElevenLabsVoiceIdSchema,
  ReplyProviderSchema,
} from './reply-elevenlabs.ts';

/**
 * `config/voice.yaml` (§9.2): how a dictated take is post-processed, and which speech engine a paired device uses until
 * it picks its own. NO KEY LIVES HERE. A provider's key is a Vault secret by name (`GROQ_API_KEY`, `CEREBRAS_API_KEY`),
 * spent only through the Vault's outbound holder; this file only ever names a provider. Today's `voice` section of
 * `config.yaml`, copied field for field.
 *
 * Who cleans up a dictated transcript: transcription itself is chosen on each device (Parakeet in the browser, or the
 * browser's own speech service) and is not configured here. Only the transcript TEXT reaches the post-processor chosen
 * here, never audio, and only when the owner dictates.
 */

export const VOICE_POST_PROCESSORS = ['off', 'groq', 'cerebras', 'login'] as const;
export const VoicePostProcessorSchema = z.enum(VOICE_POST_PROCESSORS);
export type VoicePostProcessor = z.infer<typeof VoicePostProcessorSchema>;

/** The speech engines a device can use: Parakeet in the browser, or the browser's/phone's own recognition. */
export const VOICE_ENGINES = ['parakeet', 'browser'] as const;
export const VoiceEngineSchema = z.enum(VOICE_ENGINES);
export type VoiceEngine = z.infer<typeof VoiceEngineSchema>;

/** What cleanup does: nothing, only fix transcription mistakes, or rewrite into clear sentences. */
export const VOICE_CLEANUP_STYLES = ['off', 'fix', 'polish'] as const;
export const VoiceCleanupStyleSchema = z.enum(VOICE_CLEANUP_STYLES);
export type VoiceCleanupStyle = z.infer<typeof VoiceCleanupStyleSchema>;

export const MAX_VOICE_PROMPT_CHARS = 2_000;

/** The prompts a person may rewrite. The daemon's fixed guard wraps whichever one runs and cannot be removed. */
export const VoiceCleanupPromptsSchema = z.strictObject({
  fix: z.string().trim().min(1).max(MAX_VOICE_PROMPT_CHARS).optional(),
  polish: z.string().trim().min(1).max(MAX_VOICE_PROMPT_CHARS).optional(),
});
export type VoiceCleanupPrompts = z.infer<typeof VoiceCleanupPromptsSchema>;

/** The shipped wording of each prompt; "Reset to default" in Settings writes nothing and falls back to these. */
export const DEFAULT_VOICE_CLEANUP_PROMPTS: Readonly<Record<Exclude<VoiceCleanupStyle, 'off'>, string>> = {
  fix: 'Fix transcription errors in the dictated text: misheard or misspelled words, punctuation and capitalization. Keep the speaker\u2019s own wording, order and meaning; do not rephrase.',
  polish:
    'Rewrite the dictated text into clear, well-formed sentences with correct spelling, punctuation and capitalization. Keep the same meaning and every fact; do not add, answer or explain anything.',
};

/** The speed of this machine's own reply voice (Kokoro): 1.0 is the voice as it is, the least 0.8, the most 4.0, in steps of 0.1. */
export const REPLY_SPEED_MIN = 0.8;
export const REPLY_SPEED_MAX = 4;
export const REPLY_SPEED_STEP = 0.1;
export const REPLY_SPEED_DEFAULT = 1;
export const ReplySpeedSchema = z
  .number()
  .min(REPLY_SPEED_MIN)
  .max(REPLY_SPEED_MAX)
  .refine(value => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, 'a step of 0.1');

/**
 * The reply voice a ferret's `<voice>` lines are read in during voice mode (`replyVoice`): Kokoro on this machine
 * (the default, free) or ElevenLabs on the owner's own account. NO KEY LIVES HERE: ElevenLabs is spent through the Vault's
 * outbound holder by the secret's NAME (`ELEVENLABS_API_KEY`).
 */
export const ReplyVoiceConfigSchema = z.strictObject({
  provider: ReplyProviderSchema.default('kokoro'),
  /**
   * How fast THIS MACHINE's voice (Kokoro) speaks, from the next sentence on (read at each line, no restart); absent is 1.0, exactly as before.
   * ElevenLabs is not covered. Not a loosening: it spends and sends nothing.
   */
  speed: ReplySpeedSchema.optional(),
  elevenlabs: z
    .strictObject({
      /** The voice to speak with; the picker in Settings writes it with its name. */
      voiceId: ElevenLabsVoiceIdSchema.optional(),
      voiceName: z.string().trim().min(1).max(100).optional(),
      model: z.string().trim().min(1).max(64).default(ELEVENLABS_DEFAULT_MODEL),
      /** The most characters of speech sent to ElevenLabs in one machine-day. Past it, the device's own voice reads. */
      dailyChars: z.number().int().min(1).max(ELEVENLABS_MAX_DAILY_CHARS).default(ELEVENLABS_DEFAULT_DAILY_CHARS),
    })
    .prefault({}),
});
export type ReplyVoiceConfig = z.infer<typeof ReplyVoiceConfigSchema>;

export const VoiceConfigSchema = z.strictObject({
  /** Which voice reads a ferret's spoken lines in voice mode. */
  replyVoice: ReplyVoiceConfigSchema.prefault({}),
  /**
   * The speech engine a device paired to this machine uses until that device picks its own (New machine
   * setup's Voice step writes it). Transcription always runs ON the device; this only names the default.
   * `parakeet` means "Parakeet on this device": every device resolves it to Parakeet TDT 110M (a person's own pick
   * in Settings › Voice always wins); `browser` is the browser's own recognition.
   */
  defaultEngine: VoiceEngineSchema.optional(),
  /**
   * What turns speech into words on the MACHINE (voice mode on this machine): `tiny` (TinyASR: needs less power, makes more mistakes),
   * `fast` (Parakeet), `google` or `google-small`. A person's pick; never a default switch. Absent: nothing was picked, so a fresh Install takes
   * TinyASR, and a machine that already has another engine's files keeps that one until its person asks for the lighter one.
   */
  machineEngine: VoiceMachineEngineSchema.optional(),
  /**
   * Whether a small keyword model listens for "stop", "wait", "hold on", "pause", "cancel" and "no" while a reply plays, so the person's
   * word cuts it even when the speech detector heard nothing. Off (or the model not installed) is today's path alone, exactly.
   */
  keywordSpotter: z.boolean().default(true),
  /**
   * Whether voice mode repairs a turn's misheard names and files from the last messages of the ferret's conversation ("parakeet session dot ts"
   * becomes parakeet-session.ts when that file was just discussed). It only moves a word toward one already in the conversation, never to one that
   * is not, and never touches everyday English. Off is the product glossary alone, exactly.
   */
  contextTerms: z.boolean().default(true),
  /**
   * "Send short words too" (Settings › Voice › Voice mode). Off, a turn that is only a noise ("um", or "okay" while the ferret works)
   * waits for the words that follow, and stays unsent when none come. On, every word is sent. The app writes the key only while it is on.
   */
  sendShortWords: z.boolean().default(false),
  postProcessing: z
    .strictObject({
      provider: VoicePostProcessorSchema.default('off'),
      /** `provider: login` only: the login (credential id) whose model cleans up the text. */
      login: NonEmptyStringSchema.optional(),
      /** The model the provider runs; the provider's own default when unset. */
      model: NonEmptyStringSchema.optional(),
      /** What cleanup does to a take: nothing, fix mistakes only, or polish into clear sentences. */
      style: VoiceCleanupStyleSchema.default('fix'),
      /** Your own wording of a style's prompt; the shipped default when a style is not listed. */
      prompts: VoiceCleanupPromptsSchema.prefault({}),
      /** Send the last few messages of the session as read-only reference so names and terms are spelled right. */
      useConversation: z.boolean().default(false),
      /** How many of the latest messages that reference holds. */
      conversationMessages: z.number().int().min(1).max(10).default(8),
    })
    .check(ctx => {
      const value = ctx.value;
      if (value.provider === 'login' && value.login === undefined) {
        ctx.issues.push({
          code: 'custom',
          message: 'provider: login needs "login" — the login whose model cleans up the text',
          input: value,
          path: ['login'],
        });
      }
      if (value.provider !== 'login' && value.login !== undefined) {
        ctx.issues.push({
          code: 'custom',
          message: `"login" is only read with provider: login — this one is provider: ${value.provider}`,
          input: value.login,
          path: ['login'],
        });
      }
    })
    .prefault({}),
});
export type VoiceConfig = z.infer<typeof VoiceConfigSchema>;

/** The voice settings a state home with no `voice.yaml` behaves as: no post-processing. */
export const DEFAULT_VOICE_CONFIG: VoiceConfig = VoiceConfigSchema.parse({});

/**
 * Which edits of `voice.yaml` LOOSEN where the owner's words go (docs/config-files.md rule 2, today's `voiceLoosening`,
 * copied rule for rule): a loosening edit is HELD for the owner and the tighter version stays in effect. Dictated text
 * newly sent to a cleanup provider, or to a different one (another provider, another login), spends and sends the
 * owner's words somewhere new; so does letting recent conversation messages ride along. Turning cleanup off, a model,
 * a prompt and fewer conversation messages never loosen.
 */
export function voiceLoosens(before: VoiceConfig | undefined, after: VoiceConfig | undefined): readonly string[] {
  const from = (before ?? DEFAULT_VOICE_CONFIG).postProcessing;
  const to = (after ?? DEFAULT_VOICE_CONFIG).postProcessing;
  const destination = to.provider === 'login' ? `the login ${to.login ?? ''}`.trim() : to.provider;
  const sends = to.provider !== 'off' && to.style !== 'off';
  const wasSending = from.provider !== 'off' && from.style !== 'off';
  const moved = sends && (!wasSending || from.provider !== to.provider || from.login !== to.login);
  const context = to.useConversation && !from.useConversation && to.style !== 'off';
  return [
    ...(moved ? [`dictated text now goes to ${destination} to be cleaned up`] : []),
    ...(context ? ['recent conversation messages may now go to the cleanup provider to help clean up dictation'] : []),
    ...replyVoiceLoosens(before, after),
  ];
}

/**
 * The reply voice's loosenings: a ferret's spoken lines newly sent to ElevenLabs, said with the one cost sentence (they leave this machine and are billed
 * per character), a different model (priced differently), and a higher daily character cap. The model and the cap are judged WHATEVER THE
 * PROVIDER IS (a text that takes the provider away must not let a higher limit through, and a move names its model too), except that
 * under the free voice going back to the SHIPPED default limit or model is a stop and is never held. Moving back to Kokoro, picking
 * another voice and a lower cap never loosen.
 */
function replyVoiceLoosens(before: VoiceConfig | undefined, after: VoiceConfig | undefined): readonly string[] {
  const from = (before ?? DEFAULT_VOICE_CONFIG).replyVoice;
  const to = (after ?? DEFAULT_VOICE_CONFIG).replyVoice;
  const moved = to.provider === 'elevenlabs' && from.provider !== 'elevenlabs';
  // Under the free voice, going back to the SHIPPED default limit or model is a stop, never a loosening (a stop must not be held).
  const free = to.provider !== 'elevenlabs';
  const shipped = DEFAULT_VOICE_CONFIG.replyVoice.elevenlabs;
  return [
    ...(to.elevenlabs.model !== from.elevenlabs.model && !(free && to.elevenlabs.model === shipped.model)
      ? [`ElevenLabs would use the model ${to.elevenlabs.model}`]
      : []),
    ...(to.elevenlabs.dailyChars > from.elevenlabs.dailyChars &&
    !(free && to.elevenlabs.dailyChars === shipped.dailyChars)
      ? [
          `the most ElevenLabs may speak in a day rises to ${to.elevenlabs.dailyChars.toLocaleString('en-US')} characters`,
        ]
      : []),
    ...(moved ? [ELEVENLABS_HELD_CHANGE] : []),
  ];
}

/** `config/voice.yaml`. Writes go through Gate's config route; an edit that loosens ({@link voiceLoosens}) is held. */
export const VOICE_CONFIG = defineConfig({
  file: 'voice.yaml',
  names: {
    'replyVoice.provider': 'Voice that reads replies',
    'replyVoice.speed': 'How fast replies are read',
    'replyVoice.elevenlabs.voiceName': 'ElevenLabs voice',
    'replyVoice.elevenlabs.model': 'ElevenLabs model',
    'replyVoice.elevenlabs.dailyChars': 'Most characters ElevenLabs may speak in a day',
    defaultEngine: 'What turns speech into words on a new device',
    machineEngine: 'What turns speech into words on this computer',
    keywordSpotter: 'Listen for "stop" while a reply plays',
    contextTerms: 'Correct names from the talk',
    sendShortWords: 'Send short words too',
    'postProcessing.provider': 'What cleans up dictated words',
    'postProcessing.login': 'Login that cleans up dictated words',
    'postProcessing.model': 'Model that cleans up dictated words',
    'postProcessing.style': 'How dictated words are cleaned up',
    'postProcessing.useConversation': 'Clean-up may read the last messages',
    'postProcessing.conversationMessages': 'How many messages the clean-up may read',
  },
  schema: VoiceConfigSchema,
  axis: 'configure',
  loosens: voiceLoosens,
});
