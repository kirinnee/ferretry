/**
 * `config/train.yaml`, read strictly. The file owns every default (the code owns none), every key is required,
 * and an unknown key is an error naming its path. The YAML text is parsed by the caller (an adapter): this module
 * takes the parsed value, so it stays pure.
 */
import { type Reader, SchemaError, type Result, bool, fail, list, lit, num, obj, ok, read, str } from './schema.ts';

const HM = /^([01]\d|2[0-3]):[0-5]\d$/u;
const hm = str(HM, 'a 24-hour HH:MM time');
const count = (min = 0, max = 100_000): Reader<number> => num({ min, max, int: true });

const zone: Reader<string> = (value, at) => {
  const name = str()(value, at);
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
  } catch {
    throw new SchemaError(at, `"${name}" is not an IANA time zone`);
  }
  return name;
};

const taskId = str(/^(F\d+)?$/u, 'a task id like F123, or empty');

const configReader = obj({
  repo: str(/^[\w.-]+\/[\w.-]+$/u, 'owner/name'),
  base: str(/^[^\s]+$/u, 'a branch name'),
  timeZone: zone,
  github: obj({ account: str(/^[\w-]+$/u, 'a GitHub login') }),
  day: obj({
    from: hm,
    to: hm,
    minReady: count(1),
    maxWaitMinutes: count(1),
    reviewHold: obj({ minReviewing: count(1), maxMinutes: count(0) }),
  }),
  night: obj({ cutAt: hm, followOn: bool }),
  maxSize: count(1, 100),
  oneTrainAtATime: lit(true),
  onRed: obj({
    mode: lit('eject-first', 'fix-hold'),
    infraReruns: count(0, 5),
    fixRounds: count(1, 5),
    fixWaitMinutes: count(1),
    bisect: lit('prefixes'),
    probeAttempts: count(1, 5),
  }),
  busy: obj({ namespaceQueuedMinutes: count(0) }),
  notify: obj({ leads: list(str(/^[\w-]+$/u, 'a callsign'), { min: 1 }) }),
  board: obj({ task: taskId }),
  land: obj({ auto: bool }),
  hold: obj({ maxHours: count(1) }),
  api: obj({ writeSpacingMs: count(0), runPollMinutes: count(0), secondaryLimitBackoffSeconds: count(1) }),
  eta: obj({ samples: count(1), minSamples: count(1), defaultMinutes: count(1) }),
  workflows: obj({ bisect: str(/^[\w.-]+\.ya?ml$/u, 'a workflow file name') }),
  alarms: obj({
    staleReadyMinutes: count(1),
    trainRunningMinutes: count(1),
    checksNotStartedMinutes: count(1),
    greenUnmergedMinutes: count(1),
    namespaceBusyMinutes: count(1),
    memberNotMergedMinutes: count(1),
  }),
});

export type TrainConfig = ReturnType<typeof configReader>;

/** A parsed YAML value in, a typed configuration (or the reasons it is refused) out. */
export function parseConfig(value: unknown): Result<TrainConfig> {
  const result = read(configReader, value);
  if (!result.ok) return result;
  const c = result.value;
  if (c.day.from === c.day.to) return fail('day.from and day.to are the same time: there is no night');
  return ok(c);
}
