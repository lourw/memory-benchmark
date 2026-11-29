// Simulates a task that holds a share of the agent's memory for a fixed time.
//
// Usage: node tools/scripts/memory-task.mjs <name> <memFraction> <seconds> [<lowFraction> <rampStart> <rampEnd>]
//
//   memFraction  peak share of the agent's memory the whole task process reaches (0-1)
//   seconds      how long the task runs
//   lowFraction  optional: share the task holds before its ramp (0-memFraction)
//   rampStart    optional: point in the run where memory starts to climb (0-1)
//   rampEnd      optional: point in the run where memory reaches its peak (rampStart-1)
//
// Without the optional arguments, the task allocates its peak in the first few
// seconds and holds it (a flat profile). With them, it holds lowFraction until
// rampStart, climbs evenly to memFraction by rampEnd, and holds the peak until
// it exits. Either way it keeps its memory resident by touching every page now
// and then, and exits after <seconds>. It uses almost no CPU, so memory is the
// only resource that limits how many tasks fit on an agent.
//
// Environment:
//   MEM_BENCH_AGENT_MB    agent memory to size against. Defaults to the cgroup
//                         limit (or total memory) on Linux, and to 2048 elsewhere
//                         so a local run on a laptop stays small.
//   MEM_BENCH_TIME_SCALE  multiplies every duration, e.g. 0.05 for a quick local run.
import { readFileSync } from 'node:fs';
import os from 'node:os';

const MIB = 1024 * 1024;
const PAGE = 4096;
const CHUNK_MB = 32;
const LOG_EVERY_MS = 15_000;
const TOUCH_EVERY_MS = 10_000;
const RAMP_STEP_MS = 1_000;

const [
  name = 'task',
  fractionArg,
  secondsArg,
  lowArg,
  rampStartArg,
  rampEndArg,
] = process.argv.slice(2);
const memFraction = Number(fractionArg);
const timeScale = Number(process.env.MEM_BENCH_TIME_SCALE ?? 1);
const durationMs = Math.max(1, Number(secondsArg) * timeScale * 1000);
const ramped = lowArg !== undefined;
const lowFraction = ramped ? Number(lowArg) : memFraction;
const rampStart = ramped ? Number(rampStartArg) : 0;
const rampEnd = ramped ? Number(rampEndArg) : 0;

const usage =
  'usage: node tools/scripts/memory-task.mjs <name> <memFraction 0-1> <seconds> [<lowFraction> <rampStart 0-1> <rampEnd 0-1>]';
if (!(memFraction > 0 && memFraction < 1) || !(Number(secondsArg) > 0)) {
  console.error(usage);
  process.exit(2);
}
if (
  ramped &&
  !(
    lowFraction > 0 &&
    lowFraction <= memFraction &&
    rampStart >= 0 &&
    rampStart <= rampEnd &&
    rampEnd <= 1
  )
) {
  console.error(usage);
  process.exit(2);
}

function readLimitBytes(path) {
  try {
    const raw = readFileSync(path, 'utf8').trim();
    const bytes = Number(raw);
    return raw !== 'max' && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

function agentMemoryMb() {
  if (process.env.MEM_BENCH_AGENT_MB)
    return Number(process.env.MEM_BENCH_AGENT_MB);
  if (process.platform !== 'linux') return 2048;
  const total = os.totalmem();
  const cgroup =
    readLimitBytes('/sys/fs/cgroup/memory.max') ??
    readLimitBytes('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  return Math.floor(Math.min(total, cgroup ?? total) / MIB);
}

const rssMb = () => Math.round(process.memoryUsage().rss / MIB);

const capacityMb = agentMemoryMb();
const targetMb = Math.round(capacityMb * memFraction);
const lowMb = Math.round(capacityMb * lowFraction);
// The node process itself is part of the task's memory; allocate the rest.
const baseRssMb = rssMb();
const initialRampMs = Math.min(5_000, durationMs * 0.1);

const start = Date.now();
const elapsedMs = () => Date.now() - start;
const elapsedS = () => Math.round(elapsedMs() / 1000);
const pct = (f) => Math.round(f * 100);

console.log(
  ramped
    ? `[${name}] target ${targetMb}MB (${pct(memFraction)}% of ${capacityMb}MB) for ${Math.round(durationMs / 1000)}s, holding ${lowMb}MB (${pct(lowFraction)}%) until ${pct(rampStart)}% and peaking at ${pct(rampEnd)}%`
    : `[${name}] target ${targetMb}MB (${pct(memFraction)}% of ${capacityMb}MB) for ${Math.round(durationMs / 1000)}s`,
);

const chunks = [];
let allocatedMb = 0;

function touch() {
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += PAGE)
      chunk[i] = (chunk[i] + 1) & 0xff;
  }
}

// Grows the allocation until the whole process holds `mb`.
function growTo(mb) {
  let want = Math.max(0, mb - baseRssMb) - allocatedMb;
  while (want > 0) {
    const size = Math.min(CHUNK_MB, want);
    // fill() writes every byte, so the pages are resident, not lazily mapped zeros.
    chunks.push(Buffer.allocUnsafe(size * MIB).fill(0x5a));
    allocatedMb += size;
    want -= size;
  }
}

async function allocateOver(mb, ms) {
  const steps = Math.max(
    1,
    Math.ceil((mb - baseRssMb - allocatedMb) / CHUNK_MB),
  );
  const from = allocatedMb + baseRssMb;
  for (let i = 1; i <= steps; i++) {
    growTo(from + ((mb - from) * i) / steps);
    if (ms > 0) await new Promise((r) => setTimeout(r, ms / steps));
  }
}

await allocateOver(lowMb, initialRampMs);
console.log(`[${name}] allocated, rss ${rssMb()}MB after ${elapsedS()}s`);

const touchTimer = setInterval(touch, TOUCH_EVERY_MS);
const logTimer = setInterval(
  () => console.log(`[${name}] ${elapsedS()}s elapsed, rss ${rssMb()}MB`),
  LOG_EVERY_MS,
);

let rampTimer = null;
if (ramped && targetMb > lowMb) {
  const rampStartMs = durationMs * rampStart;
  const rampEndMs = durationMs * rampEnd;
  rampTimer = setInterval(() => {
    const t = elapsedMs();
    if (t < rampStartMs) return;
    const progress =
      rampEndMs > rampStartMs
        ? Math.min(1, (t - rampStartMs) / (rampEndMs - rampStartMs))
        : 1;
    growTo(lowMb + (targetMb - lowMb) * progress);
    if (progress >= 1) {
      clearInterval(rampTimer);
      console.log(
        `[${name}] reached peak, rss ${rssMb()}MB after ${elapsedS()}s`,
      );
    }
  }, RAMP_STEP_MS);
}

setTimeout(
  () => {
    clearInterval(touchTimer);
    clearInterval(logTimer);
    if (rampTimer) clearInterval(rampTimer);
    console.log(`[${name}] done after ${elapsedS()}s, rss ${rssMb()}MB`);
    process.exit(0);
  },
  Math.max(0, durationMs - elapsedMs()),
);
