// Demo clock (business.md, "Demo clock"): for recording a demo at a chosen
// date and time. When VITE_DEMO_CLOCK_OFFSET_MS is set (by `./dev.sh --clock`, the
// same offset the backend gets), every `new Date()` and `Date.now()` in the
// website is moved by that many milliseconds, so the screens show the demo
// time and keep ticking from it. Production builds never set it.
//
// Imported first in main.tsx, before anything reads the time.

/** Replaces the global Date with one that is `offsetMs` ahead (or behind). */
export function installDemoClock(offsetMs: number): void {
  if (!Number.isFinite(offsetMs) || offsetMs === 0) return;
  const RealDate = Date;
  if ((RealDate as { demoOffsetMs?: number }).demoOffsetMs !== undefined) return;
  const DemoDate = function (this: unknown, ...args: unknown[]) {
    // Date() without `new` returns the current time as a string.
    if (!new.target) return new RealDate(RealDate.now() + offsetMs).toString();
    return args.length === 0
      ? new RealDate(RealDate.now() + offsetMs)
      : Reflect.construct(RealDate, args, new.target);
  } as unknown as DateConstructor;
  Object.defineProperties(DemoDate, {
    prototype: { value: RealDate.prototype },
    now: { value: () => RealDate.now() + offsetMs },
    parse: { value: RealDate.parse },
    UTC: { value: RealDate.UTC },
    demoOffsetMs: { value: offsetMs },
  });
  globalThis.Date = DemoDate;
}

const raw = (import.meta.env.VITE_DEMO_CLOCK_OFFSET_MS as string | undefined ?? '').trim();
const offset = raw ? Number(raw) : 0;
if (Number.isInteger(offset) && offset !== 0) {
  installDemoClock(offset);
  console.warn(`Demo clock on: the time is ${new Date().toISOString()}`);
}
