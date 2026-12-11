import { ferretOf } from '@ferretry/core-gate/contract';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { implementDaemon } from '@ferretry/kernel/manifest';
import { CreateConfigFile, CreateConfigSchema, type ResolvedCreateConfig } from '../contract/index.ts';
import manifest from '../manifest.ts';
import { avatarVideoTools } from './lib/heygen.ts';
import { generateAudioTools } from './lib/generate-audio.ts';
import { generateImageTool } from './lib/generate-image.ts';
import { generateVideoTools } from './lib/generate-video.ts';
import { type DeliverMedia, serialQueue, type ToolAnswer } from './lib/paid-call.ts';
import { catchUpAnswers, SpendLedger } from './lib/spend.ts';

/** The answers feed is re-read this often (a Duration in whole ms; Create does not depend on std for one number). */
const CATCH_UP_EVERY_MS = 5 * 60_000;

const hostTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Create (daemon half): the agent tools that make media for a ferret that cannot, spending the owner's own keys
 * through the kernel (it places `FAL_KEY`, `ELEVENLABS_API_KEY` and `HEYGEN_API_KEY`; this plugin never holds them) under ONE daily cap
 * and an ask over a limit, and one queue, so no two calls can pass the cap together.
 *
 * THE FILE reaches the chat with no step by the ferret: Ferrets' `deliverMedia` seam writes it into the ferret's own
 * `media/` folder (`FY_MEDIA_DIR`), and the answer is one block to paste (`src: media:<name>`) under a cost line.
 */
export default implementDaemon(manifest, {
  build({ kernel, needs }) {
    // A day is counted in the file's `timeZone`, else the host's own: the rule Usage's days follow.
    const config = (): ResolvedCreateConfig => {
      const file = kernel.config.file(CreateConfigFile) ?? CreateConfigSchema.parse({});
      return { ...file, timeZone: file.timeZone ?? hostTimeZone() };
    };
    const deliver: DeliverMedia = async (ferret, name, bytes) => {
      const harness = await needs.ferrets.harness?.(ferret as FerretId, ferret as FerretId).catch(() => undefined);
      if (harness?.deliverMedia === undefined) return undefined;
      const [where] = await harness.deliverMedia([{ name, contents: bytes }]).catch(() => []);
      return where;
    };
    const now = () => new Date(kernel.clock.nowMs());
    const deps = {
      secrets: kernel.secrets,
      fetch: kernel.fetch,
      config,
      ledger: new SpendLedger(kernel.state),
      asks: needs.asks,
      now,
      deliver,
      serial: serialQueue(),
    };
    // Boot and a slow safety net: read what was answered while this plugin was not looking, from the durable cursor.
    kernel.jobs.add({
      id: 'catch-up-answers',
      schedule: { every: CATCH_UP_EVERY_MS as never },
      run: async () => {
        await deps.serial(() => catchUpAnswers(deps.asks, deps.ledger));
      },
    });
    const video = generateVideoTools({ ...deps, state: kernel.state });
    const avatar = avatarVideoTools({ ...deps, state: kernel.state });
    const generateImage = generateImageTool(deps);
    const audio = generateAudioTools(deps);
    /** A tool is a ferret's: the owner's own call has no ferret to hand the file to. */
    const forFerret =
      (run: (ferret: string, input: unknown) => Promise<ToolAnswer>) =>
      async (call: Parameters<typeof ferretOf>[0], input: unknown): Promise<ToolAnswer> => {
        const ferret = ferretOf(call);
        if (ferret === undefined)
          return {
            text: 'Making media needs the credential Ferretry gives each ferret; run it from inside a ferret.',
            isError: true,
          };
        return await run(ferret, input);
      };
    return {
      tools: {
        generate_image: forFerret(generateImage),
        generate_speech: forFerret(audio.generate_speech),
        generate_sfx: forFerret(audio.generate_sfx),
        generate_music: forFerret(audio.generate_music),
        generate_video: forFerret(video.generate_video),
        generation_status: forFerret(video.generation_status),
        generate_avatar_video: forFerret(avatar.generate_avatar_video),
        avatar_video_status: forFerret(avatar.avatar_video_status),
      },
      subscribers: {
        // An answer that landed while Create was not looking is read from the durable cursor: at boot and on each wake-up.
        'asks.v2.answered': async () => {
          await deps.serial(() => catchUpAnswers(deps.asks, deps.ledger));
        },
        // A ferret that ends takes its rejections with it: its holds are lifted, durably, on the one money queue.
        'ferrets.changed': async ({ ferret, state, gone }) => {
          if (gone === true || state === 'stopped') await deps.serial(() => deps.ledger.release(ferret));
        },
      },
    };
  },
});
