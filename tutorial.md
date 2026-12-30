# How to use Network Atlas

Network Atlas is a free, browser-based 3D outbreak simulator designed to help public health teams, students, and educators explore why infections often affect two groups unequally. It shows how contact patterns, contact turnover, starting cases, transmission risk, recovery, and targeted prevention (`In`, `Out`, or combined `Both`) work together on a network, with no software installation required.

**Live simulator:** https://antoniofl0res.github.io/network-atlas/  
**Source repository:** https://github.com/antoniofl0res/network-atlas

This guide has two parts:

- **Part 1: Public health and teaching guide** covers everything you need to run scenarios in the browser, explore static vs. dynamic contact turnover, test single-direction or combined `In` and `Out` prevention strategies, make fair "what-if" comparisons, and save figures or spreadsheets.
- **Part 2: Advanced, data analysis, and GitHub** is an optional technical reference for data analysts and developers covering `v7` JSON export schemas, static and dynamic random-number reproducibility, local setup, unit and browser tests, and formal Lean 4 verification.

## Video tutorial

[Watch the Network Atlas video tutorial (MP4)](https://antoniofl0res.github.io/network-atlas/media/NetworkAtlas_VideoTutorial_v4.mp4)

*(You can also watch this walkthrough inside the live app at any time by clicking **Tutorial** in the top header bar.)*

## Quick start (four steps)

1. **Open the simulator:** Visit https://antoniofl0res.github.io/network-atlas/ in any modern browser. A measles outbreak scenario loads automatically on seed `271828`.
2. **Choose a scenario:** Pick one of the five built-in presets in the top bar. Leave the **Run seed** unchanged if you plan to compare interventions side by side.
3. **Change one setting:** Adjust group sizes, mixing, contact rates, contact turnover, or targeted protection in the left panel, or click any person at Step 0 to infect or clear them.
4. **Run and compare:** Press **Play outbreak** (or step through one tick at a time), repeat the scenario across multiple runs, or save a PNG snapshot or CSV spreadsheet.

## Part 1: Public health and teaching guide

### Find your way around the 3D lab

The screen separates setup on the left from live results on the right. **Group A** appears as a cluster of spheres and **Group B** appears as a cluster of cubes, with dashed lines showing cross-group contacts. Every display switch below the 3D view changes only what you see on screen; hiding links or turning off glow never alters how infection spreads.

#### Four parts of the screen

- **Top header and scenario bar:** The header provides quick access to the **Tutorial** video modal, **Repeat experiment**, and **Model & assumptions**. Directly below it, the scenario bar switches between five ready-made outbreak presets and sets the **Run seed** (a number from `1` to `999,999` that locks in the exact synthetic network so you can repeat it).
- **Live numbers strip:** Displays how many people in Group A and Group B are infectious right now, each group's next-step risk, the **cumulative infection gap** (how much more of Group A vs. Group B has been newly infected since Step 0, in percentage points), and how many links cross between groups.
- **Settings panel (left):** Contains three expandable menus (**Population & mixing**, **Infection & transmission**, and **Protection & recovery**), a refresh icon to draw a brand-new random network, and a **Mean-field check** box comparing the live network against a simplified well-mixed estimate.
- **3D view, playback, and bottom panels (right):** Shows the interactive network, playback buttons (**Play outbreak**, **Step**, **Reset**, **Snapshot**, and speed from `0.5×` to `4×`), a line chart of cumulative new infections over time, the **Selected person** inspector, and a footer status line indicating whether the network is currently static or dynamic (`Static network` vs. `Dynamic network (X% turnover/step)`).

#### Exploring the 3D network

- **Move the camera:** Drag to rotate around the two clusters and scroll (or pinch) to zoom in. Click **Reset view** to recentre, or toggle **Slow camera orbit** for passive rotation during talks.
- **Inspect any person:** Click a sphere or cube (or focus the 3D canvas and press your keyboard arrow keys) to spotlight that person and their direct contacts. The **Selected person** panel displays their contact count, infectious contacts, protection status, and chance of infection on the next step. Press **Escape** or click empty space to return to the full network.
- **Seed an outbreak manually:** At **Step 0**, select any person and click **Toggle initial infection** (or press **Enter**) to start transmission from a specific individual, such as a high-contact hub or a cross-group bridge person.
- **Spotlight active spread:** Turn on **Live frontier** below the 3D view to dim inactive links and highlight only gold ties connecting an infectious person to someone who can still acquire infection. In single-direction protection mode, protected people appear with **emerald** rings; in **Both** mode, rings distinguish **emerald** (`In` only), **cyan** (`Out` only), and **violet** (`In+Out`). Recovered people (when recovery is enabled) turn muted slate.

### Start from five ready-made outbreak scenarios

The fastest way to learn or teach with Network Atlas is to pick a preset that mirrors a real public health pattern, run it once as a baseline, and then change one lever at a time. All five scenarios start with zero protected slots and `0%` contact turnover (static contacts).

| Scenario | Course of infection | People (A / B) | Same-group ties (A / B) | Avg. contacts (A / B) | Starting cases (A / B) | Risk per contact (A / B) | What it illustrates |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Measles pocket** | Recovers (8% per step) | 800 / 200 | 95% / 80% | 8 / 8 | 0% / 1% | 0.3% / 14% | An under-vaccinated smaller community amplifies measles rapidly even when the larger group has low risk. |
| **Caregiver bridge** | Recovers (8% per step) | 500 / 250 | 65% / 30% | 6 / 6 | 2% / 0% | 4.5% / 6% | Heavy cross-group mixing (like staff working across facilities, where 70% of Group B's ties link to Group A) pulls infection into a zero-case group. |
| **2022 mpox tail** | Recovers (5% per step) | 1,000 / 100 | 97% / 95% | 2 / 12 | 0% / 3% | 0.8% / 1.2% | A small, tightly connected group with 6× more contacts per person sustains a sharp wave that barely enters the wider population. |
| **HIV / STI core** | Chronic (no recovery) | 1,000 / 100 | 92% / 80% | 2 / 8 | 0.5% / 5% | 0.05% / 0.2% | Even with very low per-contact risk, chronic infection persists and concentrates in a higher-contact, higher-prevalence core. |
| **Equal baseline** | Chronic (no recovery) | 420 / 140 | 90% / 70% | 6 / 6 | 2% / 2% | 12% / 12% | Both groups share identical starting prevalence, average contacts, and transmission risk, isolating pure chance. |

### Adjust population, transmission, and prevention

Inside each group, people do not all share the same number of contacts: some have fewer ties and some act as high-contact hubs, centred around the average you choose. Because links between Group A and Group B must be mutual, moving one group's **Same-group ties** slider automatically rebalances the other group so cross-group contacts remain consistent.

When protection or recovery is active, the sidebar's **Mean-field check** switches to display an unprotected chronic baseline so you can see how much your intervention bends the trajectory.

| Setting | Range / options | Public health meaning |
| :--- | :--- | :--- |
| **People (A, B)** | `10–1,000` each (step 10) | Group sizes, supporting minority groups as small as 1% of the larger group. |
| **Same-group ties** | `0%–100%` (step 1%) | Share of a group's contacts kept within its own group. Higher values mean stronger segregation; lower values mean more bridging. |
| **Mean contacts per person** | `1–16` (step 1) | Average number of contacts per person in each group, with natural variation around that average. |
| **Contact turnover (`ω`)** | `0%–100%` (step 1%) | Share of contacts swapped between partners each step within the same tie type (`A–A`, `B–B`, `A–B`), preserving every person's contact count and cross-group mixing while reducing local saturation. |
| **Initially infected** | `0%` or `0.1%–100%` | Starting prevalence at Step 0 on a logarithmic slider so small values (such as `0.2%` or `1%`) are easy to set. |
| **Per-contact acquisition risk** | `0.01%–100%` | Chance that a susceptible person acquires infection from one infectious contact in a single step. |
| **Blocking direction** | `In`, `Out`, `Both` | **In** protects initially uninfected recipients from acquiring infection (PrEP or vaccine). **Out** reduces onward spread preemptively across all nodes (source-control or rapid-suppression enrolment; slots on initially susceptible nodes stay latent unless infected). **Both** unlocks independent **In** and **Out** budgets, allocation rules, and effectiveness settings (coloured emerald, cyan, and violet in 3D). |
| **Protected slots** (`In slots` / `Out slots` in `Both` mode) | `0–500` people (step 10, fixed at `t = 0`) | Fixed intervention supply (vaccines, PrEP, or treatment/source-control slots) assigned once at Step 0 and held constant across all steps. |
| **Allocation rule** (`In` / `Out` rules in `Both` mode) | `Random`, `Highest degree`, `Bridge nodes` (at `t = 0`) | Who receives protection at Step 0: untargeted (**Random**), most connected hubs first (**Highest degree**), or people with the most cross-group ties first (**Bridge nodes**). |
| **Prevention effectiveness** (`ε`, or `ε_in` / `ε_out` in `Both` mode) | `0%–100%` (step 1%) | How strongly protection lowers per-contact transmission risk. At `100%`, protected ties cannot transmit; below `100%`, breakthrough infections remain possible. |
| **Recovery rate** | `0%–50%` per step (step 1%) | At `0%`, infection is chronic (SI). Above `0%`, infectious people recover each step with permanent immunity (SIR). |

#### Static vs. dynamic contacts: using Contact turnover (`ω`)

On a completely static network (`Contact turnover = 0%`), an outbreak can stall early because infectious people become surrounded by neighbours who are already infected or recovered (local saturation). Raising **Contact turnover (`ω`)** under **Population & mixing** swaps a share of contacts after every step while keeping every person's exact contact count and cross-group tie count unchanged (`A–A` ties swap only with `A–A`, `B–B` with `B–B`, and `A–B` with `A–B`).

- **When to raise it:** Try setting `Contact turnover` to `15%–30%` on a clustered chronic scenario such as **HIV / STI core** or a bridge scenario such as **Caregiver bridge**. You will see links rewire in the 3D view after each step, exposing susceptible pockets that a static network would have left isolated.
- **How protection interacts with turnover:** Protected slots are assigned once at `t = 0` and remain fixed across all steps. Because contact turnover preserves every person's total degree and cross-group tie count, a person selected as a hub or bridge at Step 0 keeps that exact structural role as their specific partners change.
- **How playback and reset behave:** While turnover is above `0%`, playback continues even if no infectious-susceptible pair is linked on the current tick, as long as future swaps can still reconnect infectious and susceptible people. Clicking **Reset** restores the exact initial edges from Step 0.

#### Combining `In` and `Out` prevention (`Both` mode)

Real-world public health programmes rarely rely on a single tool alone: for example, an HIV response pairs **PrEP** (`In`, blocking acquisition among uninfected people) with **treatment as prevention / U=U** (`Out`, blocking onward spread from infectious people). Selecting **Both** under **Blocking direction** opens independent **In · Acquisition** and **Out · Onward** subcards so you can combine different budgets, targeting rules, and effectiveness levels simultaneously (for instance, targeting `In` slots to bridge nodes while assigning `Out` slots randomly across the population).

- **Decoupled comparisons:** Changing an `In` slider or rule never perturbs which nodes receive `Out` slots (and vice versa), so you can isolate the marginal gain of adding one layer on top of another on the exact same seed.
- **3D visual coding:** In **Both** mode, rings split into **emerald** (`In` only), **cyan** (`Out` only), and **violet** (`In+Out` doubly protected).

### Understand why partial ("leaky") protection wears down under repeated exposure

On each step, every infectious contact gives an independent chance of transmission:

> **Chance of infection in one step** = `1 − (1 − effective risk)^(infectious contacts)`  
> where `effective risk = baseline per-contact risk × (1 − ε_in) × (1 − ε_out)`.

Network Atlas models imperfect prevention as **leaky protection**: each protected tie has its transmission risk reduced by the effectiveness percentage, rather than making a subset of people completely immune. On a doubly protected tie in **Both** mode, `In` and `Out` effectiveness combine multiplicatively (for example, `50%` `In` plus `80%` `Out` leaves `0.50 × 0.20 = 10%` of the baseline per-contact risk, a `90%` combined reduction). Even so, when someone sits in a dense cluster with many infectious contacts, any leftover per-contact risk compounds rapidly in a single step. Turning on **Live frontier** makes this visible: protected ties stay lit in gold whenever effective blocking is below `100%`.

The table below illustrates single-step infection probability at a `12%` baseline per-contact risk (the **Equal baseline** default, single-direction mode):

| Active infectious contacts in one step | No protection (`0%`) | `50%` effective | `80%` effective | `100%` effective |
| ---: | ---: | ---: | ---: | ---: |
| 1 contact | 12.0% | 6.0% | 2.4% | 0.0% |
| 4 contacts | 40.0% | 21.9% | 9.3% | 0.0% |
| 8 contacts | 64.0% | 39.0% | 17.7% | 0.0% |
| 12 contacts | 78.4% | 52.4% | 25.3% | 0.0% |

### Run fair "what-if" tests and save your results

Because outbreaks involve chance, a single lucky or unlucky run can be misleading. Three habits keep comparisons clean:

- **Keep the Run seed fixed for fair comparisons:** To compare two strategies (such as random vs. highest-degree vaccination, `In` vs. `Both` combination prevention, `50%` vs. `90%` effectiveness, or `0%` vs. `25%` contact turnover), leave the **Run seed** number unchanged. The simulator reuses the exact same starting network and underlying chance draws, so any drop in cases comes directly from your intervention rather than a different random draw.
- **Repeat the scenario across many runs:** Click **Repeat experiment** in the top header to run your current settings across `1–100` independent networks for `1–500` steps each. Add an optional label (up to 200 characters) to remember your arm, inspect the average infection gap and the middle 90% range (5th–95th percentile), and check whether a pattern holds consistently. Treat this range as random variation across simulated outbreaks, not a clinical confidence interval.
- **Save images and spreadsheets:** Click **Snapshot** on the playback bar to save a PNG image of the current 3D view for talks or teaching slides. Click **CSV** above the line chart to download a spreadsheet of new and cumulative infections for Group A and Group B at every step, or open **View chart data** to inspect the table on screen.

---

## Part 2: Advanced, data analysis, and GitHub

You do not need anything in this section to use Network Atlas in the browser. Read on if you analyse exported JSON files in R or Python, modify the codebase locally, or run the formal Lean 4 verification suite.

### v7 export schemas and transmission-tree reconstruction

Beyond PNG snapshots and step-level CSV trajectories, Network Atlas exports complete `version: 7` JSON records for single runs and repeated experiments. Every transmission event is logged in `infectionEvents` (`[{step, nodeId, sourceId}]`). When multiple infectious neighbours hit a susceptible node in the same step, the simulator attributes transmission to the hitting neighbour with the lowest uniform draw `u` (breaking exact `2^-32` ties by lowest `source.id`), ensuring unbiased, neighbour-order-independent transmission-tree reconstruction. Dynamic-network exports (`edgeChurn > 0`) identify `scenario.prng = "counter-fmix32-step-v1"` and preserve the starting topology in `initialConditions.initialEdges` alongside the current graph in `network.edges`; `v7` exports also record separate `protectedInIds` and `protectedOutIds` arrays and per-node `protectedIn` / `protectedOut` flags.

| Export | UI button | Filename pattern | Contents and downstream use |
| :--- | :--- | :--- | :--- |
| **3D PNG snapshot** | `Snapshot` | `network-atlas-snapshot-seed-<seed>-step-<step>.png` | Current WebGL canvas rendered to PNG. |
| **Trajectory CSV** | `CSV` | `network-atlas-seed-<seed>.csv` | Commented `# key,value` parameter header followed by `step,new_infection_A,new_infection_B,total_infected_A,total_infected_B`. |
| **Complete scenario JSON** | `Scenario` | `network-atlas-scenario-seed-<seed>-step-<step>.json` | `version: 7` payload (`network-atlas-scenario`) with current graph edges, `initialConditions.initialEdges`, `protectedInIds`/`protectedOutIds`, per-node protection/SIR state/risk/exposure, `infectionEvents`, `parameters.edgeChurn`, `parameters.protectionIn*`/`protectionOut*`, `scenario.prng`, immutable `initialConditions.randomState` stream key, mean-field reference, and history. |
| **Repeated-experiment JSON** | `Download all results (JSON)` | `network-atlas-experiment-seed-<seed>-<runs>r-<steps>s.json` | `version: 7` batch (`network-atlas-repeated-experiment`, seed increment `9973`, computed in `src/experiment-worker.js`) with optional `scenario.description`, `parameters.edgeChurn`, `parameters.protectionIn*`/`protectionOut*`, `scenario.prng`, per-replicate `initialRandomState`, `protectedIds`, `protectedInIds`, `protectedOutIds`, `finalInfectedIds`, `finalRecoveredIds`, `infectionEvents`, histories, and summary statistics. |

### Reproducibility architecture and paired counterfactuals (CRN)

```mermaid
flowchart LR
    A["Seed & Parameters"] --> B["Contact Network (mulberry32)"]
    B --> C["Outbreak Steps (age-v1 static / step-v1 dynamic)"]
    C --> D["v7 JSON / CSV Export"]
    C --> E["3D View & Charts"]
    D --> F["Lean 4 Certifier"]
```

- **Network construction (`mulberry32(seed)`):** Each person draws an independent target degree from `Binomial(4k, 0.25)` (expectation `k`, range `0–4k`). Stubs are paired within and across groups while rejecting self-links and duplicate edges. Note that `buildNetwork` balances stub parity against Group A only; when total target stubs are odd, Group B has at least one unmatched stub (`sum(degreeTarget) = 2|E| + unmatched`).
- **Decoupled `Both` protection allocation:** In `Both` mode, `In` and `Out` slot selection use independent seeded streams (`mulberry32((seed ^ DOMAIN_PROT_IN) >>> 0)` with `0x5052494e` and `mulberry32((seed ^ DOMAIN_PROT_OUT) >>> 0)` with `0x50524f54`), so modifying one arm never perturbs the other arm's allocated nodes.
- **Static outbreak draws (`edgeChurn = 0`, `counter-fmix32-age-v1`):** Transmissions and recoveries use a stateless infection-age counter-based PRNG (iterative Murmur3 `fmix32`) keyed on `(streamKey, DOMAIN_TX, age, sourceId, targetId)` for transmissions and `(streamKey, DOMAIN_REC, age, nodeId, 0)` for recoveries, where `streamKey = (seed ^ 0x9e3779b9) >>> 0` is stored in `initialConditions.randomState` (and `replicates[i].initialRandomState`). Changing `protectionBudget`, `protectionIn*`/`protectionOut*`, `protectionEffectiveness`, `pA`/`pB`, or `recoveryRate` on a fixed seed preserves strict Common Random Numbers (CRN) and pathwise monotonicity in both SI and SIR modes.
- **Dynamic outbreak draws (`edgeChurn > 0`, `counter-fmix32-step-v1`):** When contact turnover is active, transmission draws switch to step-keyed coordinates `(streamKey, DOMAIN_TX, step, sourceId, targetId)` while recoveries remain age-keyed on `(streamKey, DOMAIN_REC, age, nodeId, 0)`. After transmissions and recoveries are applied at each step, `rewireEdges` runs `floor(m * edgeChurn / 2)` exogenous double-edge swap attempts within each of the three tie pools (`A–A`, `B–B`, `A–B`) using `DOMAIN_REW = 0x52455730`, rejecting self-links and duplicate edges. Because draws and edge swaps never depend on infection history, this strictly conserves per-node degrees, cross-group degrees, and edge partition while preserving strict CRN pathwise monotonicity across paired counterfactuals.

### Headless experiment CLI (`scripts/run-experiment.mjs`)

For multi-arm counterfactual comparisons, parameter sweeps, or large replicate batches beyond the browser's 100-replicate cap, Network Atlas includes a zero-dependency Node.js CLI (`Node >= 18`, documented in [AGENTS.md](AGENTS.md)) with an example config in `examples/experiment.json`:

```bash
# Run the example 3-arm comparison and print compact summary JSON
npm run experiment -- --config examples/experiment.json --summary-only

# Save full output to disk and export per-arm v7 files for Lean 4 replay certification
node scripts/run-experiment.mjs --config examples/experiment.json --out results.json --export-certifiable ./cert-exports
```

- **Fail-fast config & mixing checks:** Accepts a JSON file or `-` (stdin), merges `preset -> baseParams -> arm.params`, validates all 10 core and 12 v7 intervention parameters, and supports `balanceMixing: "A" | "B"` to enforce cross-group reciprocity.
- **CRN-paired counterfactual summaries:** When `baselineArm` is set, verifies identical population/topology parameters and `edgeChurn > 0` PRNG regime across arms, then reports pooled infections averted, incremental slots delivered per infection averted (`nnt`), disparity-gap deltas, and `personMatched` true risk reduction stratified by `In`, `Out`, and `In+Out` (avoiding the confounding inherent in naive within-arm protected vs. unprotected comparisons).
- **Lean-certifiable exports:** Passing `--export-certifiable <dir>` (with `seedStride: 9973` and `baseSeed >= 0`) writes one v7 `network-atlas-repeated-experiment` JSON file per arm ready for `certify-experiment-replay`.

### Local development and automated tests

Requires Node.js (`>= 18`) and npm. Clone the repository to inspect or edit presets in `src/model.js`, run the 54 Node unit tests (`44` in `tests/model.test.js` and `10` in `tests/run-experiment.test.js`), run headless batch experiments, build the production Vite bundle, or run the Playwright browser suite (`tests/browser-verify.mjs`):

```bash
git clone https://github.com/antoniofl0res/network-atlas.git
cd network-atlas
npm ci
npm test      # 54 Node unit tests (tests/model.test.js, tests/run-experiment.test.js)
npm run experiment -- --config examples/experiment.json --summary-only
npm run dev   # Local Vite dev server
npm run build # Production bundle in dist/
```

### Zero-dependency Lean 4 certifier

Network Atlas includes a zero-dependency Lean 4 reference engine (`certifier/`, pinned to `leanprover/lean4:v4.37.1`, `packages = []`) that checks universal structural and monotonicity invariants and performs bit-exact differential replay of `v1–v7` exports, including `Both` mode protection and dynamic `edgeChurn > 0` rewiring (requires `elan`):

```bash
cd certifier && lake build && cd ..
node certifier/ci-verify.mjs
```

- **CLI subcommands:** `certify-scenario`, `certify-experiment`, `certify-csv`, `certify-replay`, and `certify-experiment-replay`. Legacy exports remain replay-compatible (`protectionEffectiveness` defaults to `1.0` for `v1–v4`; `edgeChurn` defaults to `0.0` for `v1–v5`; single-direction protection maps cleanly onto `v1–v6`).
- **Dynamic-edge & `Both`-mode verification:** Replays `rewireEdges` (`DOMAIN_REW`), step-keyed transmissions (`counter-fmix32-step-v1`), and decoupled `In`/`Out` allocation (`DOMAIN_PROT_IN`, `DOMAIN_PROT_OUT`) bit-for-bit across `protected`, `protectedIn`, and `protectedOut`; guards the static `INFECTION_EVENT_NOT_EDGE` adjacency check when `edgeChurn > 0`.
- **Exit codes:** `0` = certified pass; `1` = certified fail (invariant violation or degenerate input); `2` = CLI, IO, or parse error.
- **Verification scope:** Checks universal conservation and monotonicity invariants in Lean 4 core plus bit-exact replay on tested and exported runs, with explicit `NaN`/`Inf` rejection and `<= 1e-12` boundary-draw monitoring. This is dataset-relative bit-exact replay rather than a proved Lean-to-JavaScript `Float64` equivalence theorem, and excludes the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Methodological limits

> Built for exploration, not outbreak forecasting: group labels represent model categories rather than biological attributes, raw group gaps do not identify their own cause, and network outcomes are statistically dependent so ordinary individual-level confidence intervals can mislead.

Network Atlas models either a static contact network (`Contact turnover = 0%`) or exogenous, degree- and mixing-preserving contact turnover (`> 0%`) with fixed `t = 0` protection allocation (`In`, `Out`, or `Both`). In all modes, the simulator omits non-degree-preserving or endogenous partner dynamics (such as people reducing contacts when unwell), latent/exposed stages, time-varying adherence or dynamic uptake, testing and contact-tracing delays, and empirical demographic calibration.

## License

Copyright (C) 2026 Antonio Flores. Licensed under the GNU General Public License v3.0 (`GPL-3.0-only`).