// Wall-clock limits in tests. GitHub's machines are shared and can be several times slower than a desk PC, so there
// (process.env.CI is set) every limit is five times as long.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};

/** The most milliseconds a test allows for work that should take under `ms` on a desk PC. */
export const wallClock = (ms: number, ci = env.CI) => (ci ? 5 * ms : ms);
