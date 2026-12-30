/**
 * The item in sight, for a message that carries it (`aboutItemText`): its title, its question and every choice, made by the one function the machine
 * and the row at the press use too. What this screen has not read of it is left out.
 */
import type { ReplyItem } from '@ferretry/core-asks/contract/v2';
import type { AgendaRound } from './agenda-round.ts';
import { asksOf } from './told-reply.ts';

export const itemOnScreen = (item: Parameters<typeof asksOf>[0], round?: AgendaRound): ReplyItem =>
  asksOf(item, round) ?? { id: item.id, title: item.title ?? '', questions: [] };
