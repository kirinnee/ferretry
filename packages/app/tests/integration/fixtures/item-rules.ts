/** Made-up rules for the real app's chosen-item browser scene. No live daemon or owner data. */
import type { TransportRequest } from '../../../src/client/transport.ts';

export const itemRuleRoutes = (): Record<string, (request: TransportRequest) => unknown> => {
  const at = '2026-10-01T20:00:00Z';
  let rows = Array.from({ length: 8 }, (_, index) => ({
    id: `R${String(index + 1)}`,
    at,
    writtenBy: 'ferret',
    source: 'ferret-note',
    words:
      index === 5
        ? 'For each change to the garden notes, keep the names of the plants, their watering needs, and the reason for the change together so the next person can follow them. '
            .repeat(10)
            .trim()
        : `Made-up rule ${String(index + 1)}: keep the garden notes clear.`,
    approvedAt: index < 5 ? at : undefined,
  }));
  const answer = () => ({
    agendaItem: 'A1',
    inForce: rows.filter(row => row.approvedAt !== undefined),
    waiting: rows.filter(row => row.approvedAt === undefined),
  });
  return {
    'GET /v1/ferrets/zoe/agenda-rules': answer,
    'POST /v1/ferrets/zoe/agenda-rules': request => {
      const body = request.body as { action: string; ids?: string[]; id?: string; words?: string };
      if (body.action === 'approve')
        rows = rows.map(row => (body.ids?.includes(row.id) ? { ...row, approvedAt: at } : row));
      if (body.action === 'drop') rows = rows.filter(row => row.id !== body.id);
      if (body.action === 'replace')
        rows = rows.map(row => (row.id === body.id ? { ...row, words: body.words ?? row.words, approvedAt: at } : row));
      return answer();
    },
  };
};
