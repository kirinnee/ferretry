import { loneWords } from '../../../contract/index.ts';
import type { FerretNow } from './ferret-now.ts';

/** What a stream needs to judge a turn that is only a noise. Without it (a suite) every turn is sent. */
export interface ShortWordsPart {
  /** The person's switch "Send short words too" (`voice.yaml`), read at each such turn: on, every word is sent. */
  readonly sendAll: () => boolean;
  readonly ferret: (ferretId: string) => Promise<FerretNow>;
}

/**
 * What happens to a lone noise: `send` it at once, `hold` it for the words that follow (none come: it stays unsent, one press
 * sends it), or `drop` it (unsent at once, joined to nothing). `undefined`: it is not one, and goes the ordinary way.
 */
type LoneVerdict = 'send' | 'hold' | 'drop' | undefined;

interface LoneTurn {
  readonly turn: number;
  /** The words of this turn alone, and with the noise held before them. */
  readonly text: string;
  readonly joined: string;
}

interface Host {
  readonly part: ShortWordsPart | undefined;
  readonly streamId: string;
  readonly ferretId: () => string | undefined;
  readonly log: { info(message: string, fields?: Record<string, string | number | boolean>): void };
}

/** Judges the turns that are only a noise, and counts in the log how often that changed what happened (kinds and numbers, never a word). */
export class LoneTurns {
  private acted = 0;

  constructor(private readonly host: Host) {}

  /** Answers at once, except for a nod or a letter: those wait for what the ferret is doing. */
  judge({ turn, text, joined }: LoneTurn): LoneVerdict | Promise<LoneVerdict> {
    const { part } = this.host;
    const ferretId = this.host.ferretId();
    // A letter is judged by this turn alone (it joins nothing it does not answer); a nod and a noise with the noise held before them.
    const own = loneWords(text);
    const kind = own === 'letter' || own === 'a' ? own : loneWords(joined);
    if (part === undefined || ferretId === undefined || kind === undefined || part.sendAll()) return undefined;
    if (kind === 'a') return this.said(turn, kind, 'send');
    if (kind === 'noise') return this.said(turn, kind, 'hold');
    return part
      .ferret(ferretId)
      .catch((): FerretNow => 'unknown') // a word is never lost because the ferret could not be read
      .then(ferret =>
        this.said(turn, kind, ferret !== 'works' ? 'send' : kind === 'letter' ? 'drop' : 'hold', { ferret }),
      );
  }

  private said(
    turn: number,
    kind: string,
    did: Exclude<LoneVerdict, undefined>,
    facts: { readonly ferret?: FerretNow } = {},
  ): LoneVerdict {
    if (did !== 'send') this.acted += 1;
    this.host.log.info('voice.stream.lone', {
      stream: this.host.streamId,
      turn,
      kind,
      did,
      acted: this.acted,
      ...facts,
    });
    return did;
  }
}
