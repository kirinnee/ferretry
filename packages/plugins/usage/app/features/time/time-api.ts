import {
  type TimeAnalysis,
  TimeAnalysisSchema,
  type TimeCalls,
  TimeCallsSchema,
  type TimePack,
  type TimePackCalls,
  TimePackCallsSchema,
  TimePackSchema,
} from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';
import { readTagged } from '../held-read.ts';
import { growLive } from './pack-model.ts';

/** The part of a ferret's timeline to read finely: offsets in ms from its start. Absent means all of it. */
export interface TimeWindowQuery {
  readonly from: number;
  readonly to: number;
}

/**
 * One read of `GET /v1/ferrets/:ferretId/time`. The answer is parsed against the contract, so a daemon that sends another
 * shape is an error the page can say, never a half-drawn picture.
 */
export const fetchTime = async (
  client: UsageClient,
  ferret: string,
  window: TimeWindowQuery | undefined,
  signal?: AbortSignal,
  /** Ask for the exact sum by what the ferret did; only a page that draws it does. */
  breakdown = false,
): Promise<TimeAnalysis> =>
  TimeAnalysisSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/time', {
      params: { ferretId: ferret },
      query: {
        ...(window === undefined ? {} : { from: String(Math.floor(window.from)), to: String(Math.ceil(window.to)) }),
        ...(breakdown ? { breakdown: '1' } : {}),
      },
      // The page reads on its own when it opens: an unlock prompt waits for something the person does.
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );

/** One read of `GET /v1/ferrets/:ferretId/time/pack`, parsed against the contract like Time's. */
/** Packs a held read answered "unchanged" for (the same parsed answer; a live one has its last bars grown, so it is told by this). */
const unchangedPacks = new WeakSet<TimePack>();
export const packWasUnchanged = (pack: TimePack): boolean => unchangedPacks.has(pack);

export const fetchPack = async (
  client: UsageClient,
  ferret: string,
  signal?: AbortSignal,
  press = false,
  /** Ask for each lane's exact sum too: only while a section that draws it is open. It is part of the held read's key. */
  breakdown = false,
): Promise<TimePack> => {
  // A poll asks "has it changed?" with the tag it holds; a read a person pressed (Try again) is whole. An unchanged pack is the same
  // object, except while a lane is live: its last bars grow from the page's own clock, since the daemon says nothing new for minutes.
  // With the breakdown asked, a lane carries its exact sum and is never grown (growLive leaves it): the daemon's own numbers stand.
  const read = await readTagged(
    client,
    'GET /v1/ferrets/:ferretId/time/pack',
    { params: { ferretId: ferret }, ...(breakdown ? { query: { breakdown: '1' } } : {}), signal },
    TimePackSchema,
    press,
  );
  const answer = read.unchanged ? growLive(read.value, Date.now() - read.wholeAt) : read.value;
  if (read.unchanged) unchangedPacks.add(answer);
  return answer;
};

/** One read of `GET /v1/ferrets/:ferretId/time/pack/calls`: the command tree over the pack, parsed against the contract like the rest. */
export const fetchPackCalls = async (
  client: UsageClient,
  ferret: string,
  signal?: AbortSignal,
): Promise<TimePackCalls> =>
  TimePackCallsSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/time/pack/calls', {
      params: { ferretId: ferret },
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );

/** One read of `GET /v1/ferrets/:ferretId/time/calls`, parsed against the contract like Time's. */
export const fetchCalls = async (client: UsageClient, ferret: string, signal?: AbortSignal): Promise<TimeCalls> =>
  TimeCallsSchema.parse(
    await client.call('GET /v1/ferrets/:ferretId/time/calls', {
      params: { ferretId: ferret },
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );
