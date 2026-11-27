// Writes one project per task under projects/<tier>/<name>/project.json.
//
// Usage: node tools/scripts/generate-projects.mjs
//
// Change TIERS below and re-run to reshape the benchmark. Each task gets a fixed
// memory share and duration, spread evenly over its tier's range and shuffled
// with a fixed seed, so every run of the benchmark has the same tasks and their
// resource profiles settle after a run or two.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const TIERS = [
  // Two of these never fit on one agent. Each leaves 25-40% of the agent free,
  // enough for one medium task or a handful of small ones.
  { tier: 'heavy', count: 12, mem: [0.6, 0.75], seconds: [180, 300] },
  { tier: 'medium', count: 24, mem: [0.12, 0.22], seconds: [60, 150] },
  { tier: 'small', count: 60, mem: [0.02, 0.06], seconds: [5, 30] },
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

for (const { tier, count, mem, seconds } of TIERS) {
  const mems = shuffled(spread(mem, count), random);
  const durations = shuffled(spread(seconds, count), random);
  const width = String(count).length;

  for (let i = 0; i < count; i++) {
    const name = `${tier}-${String(i + 1).padStart(Math.max(2, width), '0')}`;
    const memFraction = Number(mems[i].toFixed(3));
    const durationSeconds = Math.round(durations[i]);
    const dir = join(ROOT, tier, name);
    mkdirSync(dir, { recursive: true });
    const project = {
      name,
      $schema: '../../../node_modules/nx/schemas/project-schema.json',
      projectType: 'library',
      tags: [`tier:${tier}`],
      targets: {
        [tier]: {
          command: `node tools/scripts/memory-task.mjs ${name} ${memFraction} ${durationSeconds}`,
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
