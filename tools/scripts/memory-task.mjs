// Simulates a task that holds a fixed share of the agent's memory for a fixed time.
//
// Usage: node tools/scripts/memory-task.mjs <name> <memFraction> <seconds>
//
//   memFraction  share of the agent's memory the whole task process should reach (0-1)
//   seconds      how long the task runs
//
// The task allocates its memory in the first few seconds, keeps it resident by
// touching every page now and then, and exits after <seconds>. It uses almost
// no CPU, so memory is the only resource that limits how many tasks fit on an
// agent.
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

const [name = 'task', fractionArg, secondsArg] = process.argv.slice(2);
const memFraction = Number(fractionArg);
const timeScale = Number(process.env.MEM_BENCH_TIME_SCALE ?? 1);
const durationMs = Math.max(1, Number(secondsArg) * timeScale * 1000);

if (!(memFraction > 0 && memFraction < 1) || !(Number(secondsArg) > 0)) {
  console.error(
    'usage: node tools/scripts/memory-task.mjs <name> <memFraction 0-1> <seconds>',
  );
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
// The node process itself is part of the task's peak; allocate the rest.
const allocateMb = Math.max(0, targetMb - rssMb());
const rampMs = Math.min(5_000, durationMs * 0.1);

const start = Date.now();
const elapsedS = () => Math.round((Date.now() - start) / 1000);

console.log(
  `[${name}] target ${targetMb}MB (${Math.round(memFraction * 100)}% of ${capacityMb}MB) for ${Math.round(durationMs / 1000)}s`,
);

const chunks = [];

function touch() {
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += PAGE)
      chunk[i] = (chunk[i] + 1) & 0xff;
  }
}

async function ramp() {
  const count = Math.ceil(allocateMb / CHUNK_MB);
  const pauseMs = count > 0 ? rampMs / count : 0;
  let left = allocateMb;
  for (let i = 0; i < count; i++) {
    const mb = Math.min(CHUNK_MB, left);
    // fill() writes every byte, so the pages are resident, not lazily mapped zeros.
    chunks.push(Buffer.allocUnsafe(mb * MIB).fill(0x5a));
    left -= mb;
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  }
}

await ramp();
console.log(`[${name}] allocated, rss ${rssMb()}MB after ${elapsedS()}s`);

const touchTimer = setInterval(touch, TOUCH_EVERY_MS);
const logTimer = setInterval(
  () => console.log(`[${name}] ${elapsedS()}s elapsed, rss ${rssMb()}MB`),
  LOG_EVERY_MS,
);

setTimeout(
  () => {
    clearInterval(touchTimer);
    clearInterval(logTimer);
    console.log(`[${name}] done after ${elapsedS()}s, rss ${rssMb()}MB`);
    process.exit(0);
  },
  Math.max(0, durationMs - (Date.now() - start)),
);
