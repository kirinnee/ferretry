/**
 * The three surfaces Lessons contributes (§2.3): the Lessons screen, a ferret's toolbar panel and the Settings tab.
 */

import { daemonHomeHref, useOptionalRouter } from '@ferretry/app';
import { useMemo } from 'react';
import type { LessonsConnection } from './api.ts';
import { FerretLessonsPanel } from './ferret-lessons-panel.tsx';
import { LessonsPage } from './lessons-page.tsx';
import { LessonsSettingsSurface } from './lessons-settings.tsx';

/** The screen's path (per daemon, so under `/d/<daemon>/`), which a "View in Lessons" returns to. */
export const LESSONS_PATH = 'lessons';

/** Where "View in Lessons" goes from the route on screen: the Lessons screen of the daemon the reader is under. */
export const lessonsHref = (route: object): string => {
  const daemon = 'daemon' in route && typeof route.daemon === 'string' ? route.daemon : undefined;
  return daemon === undefined ? `/${LESSONS_PATH}` : `${daemonHomeHref(daemon)}/${LESSONS_PATH}`;
};

export function lessonsSurfaces(connection: LessonsConnection) {
  function LessonsScreen() {
    const router = useOptionalRouter();
    const navigate = useMemo(() => (router === null ? undefined : router.navigate), [router]);
    const daemon =
      router !== null && 'daemon' in router.route && typeof router.route.daemon === 'string'
        ? router.route.daemon
        : undefined;
    return (
      <LessonsPage
        connection={connection}
        {...(daemon === undefined ? {} : { daemon })}
        {...(navigate === undefined ? {} : { onNavigate: to => navigate(to) })}
      />
    );
  }

  function FerretLessons({ subject }: { readonly subject?: string }) {
    const router = useOptionalRouter();
    if (subject === undefined) return null;
    return (
      <FerretLessonsPanel
        connection={connection}
        ferretId={subject}
        {...(router === null ? {} : { onViewLessons: () => router.navigate(lessonsHref(router.route)) })}
      />
    );
  }

  function LessonsSettings() {
    return <LessonsSettingsSurface connection={connection} />;
  }

  return { LessonsScreen, FerretLessons, LessonsSettings };
}
