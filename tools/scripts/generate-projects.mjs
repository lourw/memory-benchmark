// Writes one project per task under projects/<tier>/<name>/project.json.
//
// Usage: node tools/scripts/generate-projects.mjs
//
// Change TIERS below and re-run to reshape the benchmark. Each task gets a fixed
// peak memory share and duration, spread evenly over its tier's range and
// shuffled with a fixed seed, so every run of the benchmark has the same tasks
// and their resource profiles settle after a run or two.
//
// A tier with `ramp` gives every task the same memory shape: it holds `low`
// until `start` of its run, climbs to its peak by `end`, and holds the peak
// until it exits. A tier without `ramp` holds its peak from the start.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Shares are of the agent's real memory (8601 MB on linux-medium-js). Nx Cloud
// packs against a 6144 MB budget, plus about 160 MB of overhead per task.
const TIERS = [
  // Two never fit at their peaks (2 x 40% = 6880 MB > 6144 MB). Before the
  // ramp they hold 8%, so a packer that reads memory over time can start
  // mediums, many smalls, or a second heavy beside one early in its run. A
  // packer that reserves each task's peak for its whole run can fit only one
  // medium or a few smalls beside a heavy.
  {
    tier: 'heavy',
    count: 20,
    mem: [0.4, 0.48],
    seconds: [150, 240],
    ramp: { low: 0.08, start: 0.55, end: 0.8 },
  },
  {
    tier: 'medium',
    count: 40,
    mem: [0.12, 0.2],
    seconds: [45, 120],
    ramp: { low: 0.03, start: 0.5, end: 0.75 },
  },
  // Flat and short: the filler that packs into whatever room is left.
  { tier: 'small', count: 120, mem: [0.01, 0.03], seconds: [5, 30] },
];

const ROOT = 'projects';

function mulberry32(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(values, random) {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function spread([lo, hi], count) {
  return Array.from({ length: count }, (_, i) =>
    count === 1 ? (lo + hi) / 2 : lo + ((hi - lo) * i) / (count - 1),
  );
}

rmSync(ROOT, { recursive: true, force: true });

const random = mulberry32(20261127);
const summary = [];

for (const { tier, count, mem, seconds, ramp } of TIERS) {
  const mems = shuffled(spread(mem, count), random);
  const durations = shuffled(spread(seconds, count), random);
  const width = String(count).length;

  for (let i = 0; i < count; i++) {
    const name = `${tier}-${String(i + 1).padStart(Math.max(2, width), '0')}`;
    const memFraction = Number(mems[i].toFixed(3));
    const durationSeconds = Math.round(durations[i]);
    const shape = ramp ? ` ${ramp.low} ${ramp.start} ${ramp.end}` : '';
    const dir = join(ROOT, tier, name);
    mkdirSync(dir, { recursive: true });
    const project = {
      name,
      $schema: '../../../node_modules/nx/schemas/project-schema.json',
      projectType: 'library',
      tags: [`tier:${tier}`],
      targets: {
        [tier]: {
          command: `node tools/scripts/memory-task.mjs ${name} ${memFraction} ${durationSeconds}${shape}`,
        },
      },
    };
    writeFileSync(
      join(dir, 'project.json'),
      JSON.stringify(project, null, 2) + '\n',
    );
    summary.push({ tier, name, memFraction, durationSeconds });
  }
}

for (const { tier } of TIERS) {
  const tasks = summary.filter((t) => t.tier === tier);
  const work = tasks.reduce((s, t) => s + t.durationSeconds, 0);
  const memWork = tasks.reduce(
    (s, t) => s + t.durationSeconds * t.memFraction,
    0,
  );
  console.log(
    `${tier.padEnd(6)} ${String(tasks.length).padStart(3)} tasks, ${Math.round(work / 60)} task-minutes, ${(memWork / 60).toFixed(1)} agent-memory-minutes`,
  );
}
