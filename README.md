# memory-benchmark

A DTE benchmark for memory-bound task packing. Its tasks are sized against the
agent's memory, so packing is limited by memory, not by parallelism or CPU.
Each task allocates a fixed share of the agent's memory, keeps it resident,
uses almost no CPU, and exits after a fixed time.

| Tier     | Tasks | Memory per task | Duration  | Target   |
| -------- | ----- | --------------- | --------- | -------- |
| `heavy`  | 12    | 40-48%          | 180-300 s | `heavy`  |
| `medium` | 24    | 12-22%          | 60-150 s  | `medium` |
| `small`  | 60    | 2-6%            | 5-30 s    | `small`  |

Percentages are of the agent's real memory (8601 MB on `linux-medium-js`). Nx
Cloud packs against a smaller budget of 6144 MB, and the agent's own processes
take about 900 MB of it. Heavy tasks are sized so that two never fit in that
budget, while any small task, and sometimes a smaller medium one, still fits
beside a heavy task. The heavy tasks are the longest, so they start first. With
4 agents they set a floor of about 12 minutes. If top-up and backfill fill the
room beside each heavy task with medium and small tasks, the run finishes close
to that floor. If they don't, the medium and small tasks run after the heavy
ones and the run takes longer.

Memory is measured from the whole task process, so the resource profiles see
the shares in the table. Profiles need a run or two to settle before packing
uses them.

## Running

```bash
npx nx run-many -t heavy medium small
```

CI runs this on 4 `linux-medium-js` agents (`.nx/ci-config.yaml`) with
continuous assignment and task packing on (`.github/workflows/ci.yml`).

Every task is cacheable. Bump `bust` in `nx.json` to make every task run again.

Environment variables for `tools/scripts/memory-task.mjs`:

- `MEM_BENCH_AGENT_MB`: agent memory to size against. Defaults to the cgroup
  limit (or total memory) on Linux, and to 2048 MB elsewhere.
- `MEM_BENCH_TIME_SCALE`: multiplies every duration.

A quick local run that stays small:

```bash
MEM_BENCH_AGENT_MB=500 MEM_BENCH_TIME_SCALE=0.02 npx nx run-many -t heavy medium small
```

## Changing the tasks

Edit `TIERS` in `tools/scripts/generate-projects.mjs` and run:

```bash
node tools/scripts/generate-projects.mjs
```

It rewrites `projects/` and prints the total work for each tier. Memory shares
and durations are spread evenly over each tier's range and shuffled with a
fixed seed, so a task keeps the same size from run to run.
