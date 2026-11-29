# memory-benchmark

A DTE benchmark for memory-bound task packing. Its tasks are sized against the
agent's memory, so packing is limited by memory, not by parallelism or CPU.
Each task allocates a share of the agent's memory, keeps it resident, uses
almost no CPU, and exits after a fixed time.

| Tier     | Tasks | Peak memory | Memory shape                                   | Duration  | Target   |
| -------- | ----- | ----------- | ---------------------------------------------- | --------- | -------- |
| `heavy`  | 20    | 40-48%      | 8% until 55% of its run, climbs to peak by 80% | 150-240 s | `heavy`  |
| `medium` | 40    | 12-20%      | 3% until 50% of its run, climbs to peak by 75% | 45-120 s  | `medium` |
| `small`  | 120   | 1-3%        | flat                                           | 5-30 s    | `small`  |

Percentages are of the agent's real memory (8601 MB on `linux-medium-js`). Nx
Cloud packs against a smaller budget of 6144 MB, plus about 160 MB of overhead
for each running task.

The benchmark is built to show whether packing by memory over time beats
packing by peak memory:

- **Packing by peak** reserves each running task's peak for its whole run. Two
  heavy tasks never fit at their peaks, so each agent runs one heavy task at a
  time, with room for about one medium or a few smalls beside it. The 20 heavy
  tasks then set a floor of about 16 minutes on 4 agents.
- **Packing by memory over time** can see that a heavy task holds only 8% for
  the first half of its run. In that window it can start mediums, many smalls,
  or a second heavy task whose peak comes after the first one ends. Each agent
  should run more tasks at once, and the run should finish under that floor.

Memory is measured from the whole task process, so the resource profiles see
the shares and shapes in the table. Profiles need a run or two to settle before
packing uses them. Without profiles, packing falls back to 3 tasks per agent,
and three heavy tasks at their peaks run an agent out of memory. So the first
run after the profiles are cleared needs the heavy assignment rule (see
`.nx/ci-config.yaml` history).

## Running

```bash
npx nx run-many -t heavy medium small
```

CI runs this on 4 `linux-medium-js` agents (`.nx/ci-config.yaml`) with
continuous assignment and task packing on (`.github/workflows/ci.yml`).

Every task is cacheable. Bump `bust` in `nx.json` to make every task run again.

`tools/scripts/memory-task.mjs <name> <peak> <seconds> [<low> <rampStart> <rampEnd>]`
runs one task. Its header explains the arguments.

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

It rewrites `projects/` and prints the total work for each tier. Peak memory
shares and durations are spread evenly over each tier's range and shuffled with
a fixed seed, so a task keeps the same size from run to run. A tier's `ramp`
sets the memory shape for all its tasks. Changing sizes or shapes leaves the
old resource profiles in place, and they fade only slowly, so clear them before
measuring.
