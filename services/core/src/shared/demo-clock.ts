// Demo clock (business.md, "Demo clock"): for recording a demo at a chosen
// date and time. When DEMO_CLOCK_OFFSET_MS is set, every `new Date()` and
// `Date.now()` in this process is moved by that many milliseconds, so the
// clock keeps ticking from the chosen time. `./dev.sh --clock` (or
// `./start.sh --clock`) computes the offset once and gives the same value to
// auth, core, the seed and both apps, so they all agree. The production
// overlay forces it empty.
//
// Imported first in main.ts, before anything reads the time.
//
// Calls to other servers that sign requests with the time (MinIO refuses a
// request more than 15 minutes off its own clock) run inside withRealClock().

import { AsyncLocalStorage } from 'node:async_hooks';

const realClock = new AsyncLocalStorage<true>();

/**
 * Runs `fn` (and everything it awaits) on the real time, even when the demo
 * clock is on. For signed requests to other servers, such as MinIO.
 */
export function withRealClock<T>(fn: () => T): T {
  return realClock.run(true, fn);
}

/** Replaces the global Date with one that is `offsetMs` ahead (or behind). */
export function installDemoClock(offsetMs: number): void {
  if (!Number.isFinite(offsetMs) || offsetMs === 0) return;
  const RealDate = Date;
  const shift = () => (realClock.getStore() ? 0 : offsetMs);
  if ((RealDate as { demoOffsetMs?: number }).demoOffsetMs !== undefined) return;
  const DemoDate = function (this: unknown, ...args: unknown[]) {
    // Date() without `new` returns the current time as a string.
    if (!new.target) return new RealDate(RealDate.now() + shift()).toString();
    return args.length === 0
      ? new RealDate(RealDate.now() + shift())
      : Reflect.construct(RealDate, args, new.target);
  } as unknown as DateConstructor;
  Object.defineProperties(DemoDate, {
    prototype: { value: RealDate.prototype },
    now: { value: () => RealDate.now() + shift() },
    parse: { value: RealDate.parse },
    UTC: { value: RealDate.UTC },
    demoOffsetMs: { value: offsetMs },
  });
  globalThis.Date = DemoDate;
}

/** The offset from DEMO_CLOCK_OFFSET_MS; 0 (real time) when unset. */
export function demoClockOffset(raw = process.env.DEMO_CLOCK_OFFSET_MS): number {
  const value = raw?.trim();
  if (!value) return 0;
  const offset = Number(value);
  if (!Number.isInteger(offset))
    throw new Error(`DEMO_CLOCK_OFFSET_MS must be a whole number of milliseconds, got "${value}"`);
  return offset;
}

const offset = demoClockOffset();
if (offset !== 0) {
  installDemoClock(offset);
  console.warn(`Demo clock on: the time is ${new Date().toISOString()} (offset ${offset} ms)`);
}
