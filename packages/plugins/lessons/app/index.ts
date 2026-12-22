import { forSubject, provideToShell } from '@ferretry/app';
import type { AppComponent, PanelProps } from '@ferretry/kernel/manifest';
import { implementApp } from '@ferretry/kernel/manifest';
import manifest from '../manifest.ts';
import { lessonsCommands } from './command-bar.ts';
import { lessonsStepPanel } from './features/onboarding/step-panel.tsx';
import { lessonsConnection } from './src/api.ts';
import { lessonsSurfaces } from './src/surfaces.tsx';

/** Lessons' app half (§2.3): the Lessons screen, a ferret's toolbar panel and the Settings tab. */
export default provideToShell(
  implementApp(manifest, {
    build: ({ client }) => {
      const connection = lessonsConnection(manifest.id, client);
      const { LessonsScreen, FerretLessons, LessonsSettings } = lessonsSurfaces(connection);
      return {
        screens: { lessons: LessonsScreen },
        panels: {
          'ferret-lessons': FerretLessons,
          // The first-run step's body: one page with two cards, only for its own step.
          'onboarding-step': forSubject('lessons.lessons', lessonsStepPanel(connection) as AppComponent<PanelProps>),
        },
        settings: { lessons: LessonsSettings },
      };
    },
  }),
  { commands: lessonsCommands },
);
