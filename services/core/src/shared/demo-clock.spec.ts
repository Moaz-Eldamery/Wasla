import { afterEach, describe, expect, it } from 'vitest';
import { demoClockOffset, installDemoClock, withRealClock } from './demo-clock.js';

const RealDate = Date;
const HOUR = 3_600_000;

afterEach(() => {
  globalThis.Date = RealDate;
});

describe('demo clock', () => {
  it('moves new Date() and Date.now() by the offset and keeps ticking', () => {
    const before = RealDate.now();
    installDemoClock(-5 * HOUR);
    const shifted = new Date().getTime();
    expect(shifted).toBeGreaterThanOrEqual(before - 5 * HOUR);
    expect(shifted).toBeLessThan(before - 5 * HOUR + 1000);
    expect(Math.abs(Date.now() - (RealDate.now() - 5 * HOUR))).toBeLessThan(50);
  });

  it('leaves explicit dates, parsing and instanceof unchanged', () => {
    installDemoClock(48 * HOUR);
    expect(new Date('2026-12-02T08:00:00Z').toISOString()).toBe('2026-12-02T08:00:00.000Z');
    expect(new Date(0).getTime()).toBe(0);
    expect(Date.UTC(2026, 11, 2)).toBe(RealDate.UTC(2026, 11, 2));
    expect(Date.parse('2026-12-02T00:00:00Z')).toBe(RealDate.parse('2026-12-02T00:00:00Z'));
    expect(new Date()).toBeInstanceOf(RealDate);
    expect(new RealDate()).toBeInstanceOf(Date);
    expect(typeof Date()).toBe('string');
  });

  it('gives the real time inside withRealClock, across awaits', async () => {
    installDemoClock(48 * HOUR);
    const inside = await withRealClock(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return Date.now();
    });
    expect(Math.abs(inside - RealDate.now())).toBeLessThan(50);
    expect(Date.now() - RealDate.now()).toBeGreaterThan(47 * HOUR);
  });

  it('does nothing for a zero offset', () => {
    installDemoClock(0);
    expect(Date).toBe(RealDate);
  });

  it('reads the offset from the environment value', () => {
    expect(demoClockOffset(undefined)).toBe(0);
    expect(demoClockOffset('  ')).toBe(0);
    expect(demoClockOffset('-3600000')).toBe(-3_600_000);
    expect(() => demoClockOffset('soon')).toThrow(/whole number/);
  });
});
