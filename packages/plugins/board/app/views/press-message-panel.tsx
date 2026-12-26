/**
 * The `conversation.row-body` panel `board-press`: the Board's own message about a plan's decision (the owner's yes, their wish for changes
 * with their words, their "Not now") drawn as a card on the owner's side. Conversation offers a message the Board wrote with `by: 'board'`
 * (from the send's own record, never the words) and a `frame` that draws the whole row; any other text, and every text the owner typed,
 * is handed back as `fallback` untouched. Only the exact openings of `contract/spec-presses.ts` are read; the rest stays the chat's grey line.
 */

import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ConversationRowBodyProps } from '@ferretry/plugin-conversation/contract';
import { type ReactNode, useMemo } from 'react';
import { readSpecPress } from '../../contract/index.ts';
import { PressCard } from '../components/press-card.tsx';

type RowBodyPanelProps = PanelProps &
  Partial<Omit<ConversationRowBodyProps, 'fallback'>> & { readonly fallback?: ReactNode };

export function PressMessagePanel({ entry, fallback, by, frame }: RowBodyPanelProps) {
  const text = entry?.text;
  const press = useMemo(() => (by === 'board' && text !== undefined ? readSpecPress(text) : undefined), [by, text]);
  if (fallback === undefined) return null;
  if (press === undefined || text === undefined || frame === undefined) return <>{fallback}</>;
  return <>{frame(<PressCard press={press} text={text} />) as ReactNode}</>;
}
