import { describe, expect, test } from 'bun:test';
import { panelsInSlot } from '@ferretry/app/testing';
import {
  AGENDA_CONVERSATION_SLOT as CONVERSATION_WRITES,
  CONVERSATION_ABOVE_COMPOSER_SLOT,
} from '@ferretry/plugin-conversation/contract';
import {
  type DecisionActionSlotProps,
  DECISION_ACTION_SLOT,
  TOPIC_TASKS_SLOT,
  TOPIC_HEALTH_SLOT,
} from '@ferretry/plugin-board/contract';
import { TOPIC_CHECKS_SLOT, TOPIC_WATCHES_SLOT } from '@ferretry/plugin-loops/contract';
import {
  type AgendaDecisionSlotProps,
  AGENDA_BANNER_SLOT,
  AGENDA_DECISION_ACTION_SLOT,
  AGENDA_CONVERSATION_SLOT,
  AGENDA_TOPIC_CHECKS_SLOT,
  AGENDA_TOPIC_TASKS_SLOT,
  AGENDA_TOPIC_HEALTH_SLOT,
  AGENDA_TOPIC_WATCHES_SLOT,
} from '../../../contract/index.ts';

describe('the slot Agenda offers and Conversation fills', () => {
  test('Conversation writes the name Agenda owns, and contributes the ferret’s conversation to it', () => {
    expect(CONVERSATION_WRITES).toBe(AGENDA_CONVERSATION_SLOT);
    expect(panelsInSlot(AGENDA_CONVERSATION_SLOT)).toEqual(['conversation.agenda-conversation']);
  });
});

describe('the slot Agenda offers under its header and Access fills', () => {
  test('Access puts its "notifications are off" line under the Agenda header, as v4 did on the Inbox', () => {
    expect(AGENDA_BANNER_SLOT.startsWith('agenda.')).toBe(true);
    expect(panelsInSlot(AGENDA_BANNER_SLOT)).toEqual(['access.agenda-notifications-off']);
  });
});

describe('the slot Conversation offers above its composer and Claude Code, Agenda and Voice fill', () => {
  test('Agenda puts its ferret agenda line in the slot Conversation offers above its composer', () => {
    expect(panelsInSlot(CONVERSATION_ABOVE_COMPOSER_SLOT)).toContain('agenda.ferret-agenda-line');
  });
});

describe('the slots Agenda offers on the topic page and Board and Loops fill (Work E16)', () => {
  test('Board and Loops write the names Agenda owns, and each contributes its panel', () => {
    expect(TOPIC_TASKS_SLOT).toBe(AGENDA_TOPIC_TASKS_SLOT);
    expect(TOPIC_HEALTH_SLOT).toBe(AGENDA_TOPIC_HEALTH_SLOT);
    expect(TOPIC_WATCHES_SLOT).toBe(AGENDA_TOPIC_WATCHES_SLOT);
    expect(TOPIC_CHECKS_SLOT).toBe(AGENDA_TOPIC_CHECKS_SLOT);
    expect(panelsInSlot(AGENDA_TOPIC_TASKS_SLOT)).toEqual(['board.topic-tasks']);
    expect(panelsInSlot(AGENDA_TOPIC_HEALTH_SLOT)).toEqual(['board.topic-health']);
    expect(panelsInSlot(AGENDA_TOPIC_WATCHES_SLOT)).toEqual(['loops.topic-watches']);
    expect(panelsInSlot(AGENDA_TOPIC_CHECKS_SLOT)).toEqual(['loops.topic-checks']);
  });
});

describe('the slot Agenda offers on a Decisions row and Board fills (Work E16)', () => {
  test('Board writes the name Agenda owns, contributes its spec gate to it, and reads the props the row hands', () => {
    expect(DECISION_ACTION_SLOT).toBe(AGENDA_DECISION_ACTION_SLOT);
    expect(panelsInSlot(AGENDA_DECISION_ACTION_SLOT)).toEqual(['board.decision-action']);
    // The two spellings of the props are one shape: each is assignable to the other.
    const fromAgenda = (props: AgendaDecisionSlotProps): DecisionActionSlotProps => props;
    const fromBoard = (props: DecisionActionSlotProps): AgendaDecisionSlotProps => props;
    expect([typeof fromAgenda, typeof fromBoard]).toEqual(['function', 'function']);
  });
});
