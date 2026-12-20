import { describe, expect, it } from 'bun:test';
import { closePhone, listPhones, openPhone, setHolder } from '../../../app/lib/devices-api.ts';
import { phoneClient, phoneView } from '../../support/app-client.ts';

const address = { worker: 'w1', id: 'emu-1' };

describe('the phone routes', () => {
  it('lists phones, parsed', async () => {
    const { client, calls } = phoneClient(() => ({ phones: [phoneView('emu-1')] }));
    expect((await listPhones(client)).map(phone => phone.id)).toEqual(['emu-1']);
    expect(calls[0]?.route).toBe('GET /v1/devices');
  });
  it('refuses an answer that is not a phone list', async () => {
    const { client } = phoneClient(() => ({ phones: [{ id: 'x' }] }));
    await expect(listPhones(client)).rejects.toBeDefined();
  });
  it('opens, closes and takes over by the phone’s own address', async () => {
    const { client, calls } = phoneClient(route => {
      if (route.endsWith('/open')) return phoneView('emu-1', { open: true });
      if (route.endsWith('/control')) return { holder: 'person' };
      return { closed: true };
    });
    expect((await openPhone(client, address)).open).toBe(true);
    await closePhone(client, address);
    expect(await setHolder(client, address, 'take-over')).toBe('person');
    expect(calls.map(call => call.params)).toEqual([
      { worker: 'w1', phone: 'emu-1' },
      { worker: 'w1', phone: 'emu-1' },
      { worker: 'w1', phone: 'emu-1' },
    ]);
    expect(calls[2]?.body).toEqual({ act: 'take-over' });
  });
});
