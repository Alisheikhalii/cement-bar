import { describe, expect, it } from 'vitest';
import type { QueueSseEvent } from '@cb/shared';
import { shouldDeliverQueueEvent, type QueueEventAudience } from './realtime.controller';

const event = (overrides: Partial<QueueSseEvent> = {}): QueueSseEvent => ({
  type: 'window.changed',
  tenantId: 'tenant-1',
  hallId: 'hall-1',
  at: '2026-11-28T00:00:00.000Z',
  payload: {},
  ...overrides,
});

const audience = (overrides: Partial<QueueEventAudience> = {}): QueueEventAudience => ({
  userId: 'user-1',
  role: 'CARRIER_OPERATOR',
  carrierId: 'carrier-a',
  ...overrides,
});

describe('shouldDeliverQueueEvent (F-01 SSE carrier scope)', () => {
  it('gives factory operators every carrier event in their tenant', () => {
    const factory = audience({ role: 'FACTORY_OPERATOR', carrierId: null });
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-a' }), factory)).toBe(true);
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-b' }), factory)).toBe(true);
  });

  it('delivers carrier-scoped events only to the same carrier', () => {
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-a' }), audience())).toBe(true);
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-b' }), audience())).toBe(false);
  });

  it('applies the same rule to drivers (carrier resolved from the DB)', () => {
    const driver = audience({ role: 'DRIVER', carrierId: 'carrier-a', userId: 'driver-user' });
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-a' }), driver)).toBe(true);
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-b' }), driver)).toBe(false);
  });

  it('blocks carrier-scoped events when the driver has no carrier', () => {
    const orphan = audience({ role: 'DRIVER', carrierId: null });
    expect(shouldDeliverQueueEvent(event({ carrierId: 'carrier-a' }), orphan)).toBe(false);
  });

  it('keeps unscoped events tenant-wide (shared bag/unit events)', () => {
    expect(shouldDeliverQueueEvent(event({ type: 'unit.reserved' }), audience({ carrierId: 'carrier-b' }))).toBe(true);
  });

  it('delivers user-targeted notifications only to that user', () => {
    const notification = event({ type: 'notification', userId: 'user-9', carrierId: 'carrier-z' });
    expect(shouldDeliverQueueEvent(notification, audience({ userId: 'user-9' }))).toBe(true);
    expect(shouldDeliverQueueEvent(notification, audience({ userId: 'user-1' }))).toBe(false);
  });
});
