/**
 * ASKING FOR THE RUNNING FERRETS WITHOUT BREAKING AN OLDER DAEMON. A daemon that does not know `running` refuses it (400,
 * `unknown_parameter`). The refusal is taken once per machine: the question is then asked the old way, and that machine is asked
 * the old way from then on, so a page that wants the running ferrets still works against a machine that cannot give them.
 */
import { callRefusal } from '../../shell.ts';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';

export const withRunningFallback = (request: AnalyticsRequest): AnalyticsRequest => {
  const refused = new Set<string>();
  return async (daemon, query, ask) => {
    if (ask?.running !== true || refused.has(daemon.daemonId)) return await request(daemon, query);
    try {
      return await request(daemon, query, ask);
    } catch (error) {
      if (callRefusal(error)?.code !== 'unknown_parameter') throw error;
      refused.add(daemon.daemonId);
      return await request(daemon, query);
    }
  };
};
