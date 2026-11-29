import { describe, expect, it } from 'vitest';
import { QueueSchedulerService } from './queue-scheduler.service';

/** The batch picker is pure; exercise it without a DB. */
interface Rotator {
  rotation: Map<string, number>;
  rotated(carriers: Set<string>, hallDayId: string): string[];
}
const svc = Object.create(QueueSchedulerService.prototype) as Rotator;
svc.rotation = new Map();

const set = (n: number): Set<string> => new Set(Array.from({ length: n }, (_, i) => `c${String(i).padStart(2, '0')}`));

describe('QueueSchedulerService.rotated (A5 carrier batching)', () => {
  it('hands every carrier to the engine when the set fits in one tick', () => {
    expect(svc.rotated(set(10), 'day-1')).toEqual([...set(10)]);
  });

  it('caps a tick at 10 carriers', () => {
    expect(svc.rotated(set(50), 'day-2')).toHaveLength(10);
  });

  it('covers the whole set over consecutive ticks without repeating early', () => {
    const carriers = set(35);
    const seen = new Set<string>();
    const batches: string[][] = [];
    for (let tick = 0; tick < 4; tick += 1) {
      const batch = svc.rotated(carriers, 'day-3');
      batches.push(batch);
      for (const c of batch) seen.add(c);
    }
    expect(seen.size).toBe(35); // every carrier scheduled within 4 ticks
    // Each batch is a distinct slice until the rotation wraps.
    expect(new Set(batches.flat()).size).toBe(35);
  });

  it('wraps back to the same slice after cycling through the set', () => {
    const a = [...set(20)].sort(); // 20 carriers / batch 10 => wraps every 2 calls
    const first = svc.rotated(new Set(a), 'day-4');
    svc.rotated(new Set(a), 'day-4');
    expect(svc.rotated(new Set(a), 'day-4')).toEqual(first);
  });

  it('keeps separate rotation cursors per hall day', () => {
    svc.rotated(set(30), 'day-a');
    const b = svc.rotated(set(30), 'day-b');
    expect(b[0]).toBe('c00');
  });
});
