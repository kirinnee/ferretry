import { ApiError, decodeParameter, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { z } from 'zod';
import type { ProjectJobs } from './index.ts';

const JobIdSchema = z.uuid();

/**
 * `GET /v1/projects/jobs/:id`: where a clone stands. A job is one this daemon started and still holds (its id is a random
 * uuid, only handed to whoever started it); an id it does not hold (never started, dropped after ten minutes, lost in a
 * restart) is a 404 the app reads as "start it again".
 */
export const jobRoute =
  (jobs: ProjectJobs): RouteHandler =>
  async call => {
    const id = JobIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
    if (!id.success) throw new ApiError(400, 'the job id in the path is not usable', 'invalid_job_id');
    const job = jobs.get(id.data);
    if (job === undefined) throw new ApiError(404, 'no such clone is running', 'not-found');
    return jsonResponse(job);
  };
