# How to use Network Atlas

Network Atlas is a free, browser-based 3D outbreak simulator designed to help public health teams, students, and educators explore why infections often affect two groups unequally. It shows how contact patterns, starting cases, transmission risk, recovery, and targeted prevention work together on a network, with no software installation required.

**Live simulator:** https://antoniofl0res.github.io/network-atlas/  
**Source repository:** https://github.com/antoniofl0res/network-atlas

This guide has two parts:

- **Part 1: Public health and teaching guide** covers everything you need to run scenarios in the browser, test prevention strategies, make fair "what-if" comparisons, and save figures or spreadsheets.
- **Part 2: Advanced, data analysis, and GitHub** is an optional technical reference for data analysts and developers covering v6 JSON export schemas, random-number reproducibility, local setup, and formal Lean 4 verification.

## Video tutorial

https://github.com/user-attachments/assets/43b895d0-1a68-4939-ada5-dbc989a60f49

## Quick start (four steps)

1. **Open the simulator:** Visit https://antoniofl0res.github.io/network-atlas/ in any modern browser. A measles outbreak scenario loads automatically on seed `271828`.
2. **Choose a scenario:** Pick one of the five built-in presets in the top bar. Leave the **Run seed** unchanged if you plan to compare interventions side by side.
3. **Change one setting:** Adjust group sizes, mixing, contact rates, or targeted protection in the left panel, or click any person at Step 0 to infect or clear them.
4. **Run and compare:** Press **Play outbreak** (or step through one tick at a time), repeat the scenario across multiple runs, or save a PNG snapshot or CSV spreadsheet.

## Part 1: Public health and teaching guide

### Find your way around the 3D lab

The screen separates setup on the left from live results on the right. **Group A** appears as a cluster of spheres and **Group B** appears as a cluster of cubes, with dashed lines showing cross-group contacts. Every display switch below the 3D view changes only what you see on screen; hiding links or turning off glow never alters how infection spreads.

#### Four parts of the screen

- **Scenario bar (top):** Switches between five ready-made outbreak scenarios and sets the **Run seed** (a number from `1` to `999,999` that locks in the exact synthetic network so you can repeat it).
- **Live numbers strip:** Displays how many people in Group A and Group B are infectious right now, each group's next-step risk, the **cumulative infection gap** (how much more of Group A vs. Group B has been newly infected since Step 0, in percentage points), and how many links cross between groups.
- **Settings panel (left):** Contains three expandable menus (**Population & mixing**, **Infection & transmission**, and **Protection & recovery**), a refresh icon to draw a brand-new random network, and a **Mean-field check** box comparing the live network against a simplified well-mixed estimate.
- **3D view, playback, and bottom panels (right):** Shows the interactive network, playback buttons (**Play outbreak**, **Step**, **Reset**, **Snapshot**, and speed from `0.5×` to `4×`), a line chart of cumulative new infections over time, and the **Selected person** inspector.

#### Exploring the 3D network

- **Move the camera:** Drag to rotate around the two clusters and scroll (or pinch) to zoom in. Click **Reset view** to recenter, or toggle **Slow camera orbit** for passive rotation during talks.
- **Inspect any person:** Click a sphere or cube (or focus the 3D canvas and press your keyboard arrow keys) to spotlight that person and their direct contacts. The **Selected person** panel displays their contact count, infectious contacts, protection status, and chance of infection on the next step. Press **Escape** or click empty space to return to the full network.
- **Seed an outbreak manually:** At **Step 0**, select any person and click **Toggle initial infection** (or press **Enter**) to start transmission from a specific individual, such as a high-contact hub or a cross-group bridge person.
- **Spotlight active spread:** Turn on **Live frontier** below the 3D view to dim inactive links and highlight only gold ties connecting an infectious person to someone who can still acquire infection. Protected people appear with emerald rings; recovered people (when recovery is enabled) turn muted slate.

### Start from five ready-made outbreak scenarios

The fastest way to learn or teach with Network Atlas is to pick a preset that mirrors a real public health pattern, run it once as a baseline, and then change one lever at a time. All five scenarios start with zero protected slots.

| Scenario | Course of infection | People (A / B) | Same-group ties (A / B) | Avg. contacts (A / B) | Starting cases (A / B) | Risk per contact (A / B) | What it illustrates |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| **Measles pocket** | Recovers (8% per step) | 800 / 200 | 95% / 80% | 8 / 8 | 0% / 1% | 0.3% / 14% | An under-vaccinated smaller community amplifies measles rapidly even when the larger group has low risk. |
| **Caregiver bridge** | Recovers (8% per step) | 500 / 250 | 65% / 30% | 6 / 6 | 2% / 0% | 4.5% / 6% | Heavy cross-group mixing (like staff working across facilities, where 70% of Group B's ties link to Group A) pulls infection into a zero-case group. |
| **2022 mpox tail** | Recovers (5% per step) | 1,000 / 100 | 97% / 95% | 2 / 12 | 0% / 3% | 0.8% / 1.2% | A small, tightly connected group with 6× more contacts per person sustains a sharp wave that barely enters the wider population. |
| **HIV / STI core** | Chronic (no recovery) | 1,000 / 100 | 92% / 80% | 2 / 8 | 0.5% / 5% | 0.05% / 0.2% | Even with very low per-contact risk, chronic infection persists and concentrates in a higher-contact, higher-prevalence core. |
| **Equal baseline** | Chronic (no recovery) | 420 / 140 | 90% / 70% | 6 / 6 | 2% / 2% | 12% / 12% | Both groups share identical starting prevalence, average contacts, and transmission risk, isolating pure chance. |

### Adjust population, transmission, and prevention

Inside each group, people do not all share the same number of contacts: some have fewer ties and some act as high-contact hubs, centered around the average you choose. Because links between Group A and Group B must be mutual, moving one group's **Same-group ties** slider automatically rebalances the other group so cross-group contacts remain consistent.

When protection or recovery is active, the sidebar's **Mean-field check** switches to display an unprotected chronic baseline so you can see how much your intervention bends the trajectory.

| Setting | Range / options | Public health meaning |
| :--- | :--- | :--- |
| **People (A, B)** | `10–1,000` each (step 10) | Group sizes, supporting minority groups as small as 1% of the larger group. |
| **Same-group ties** | `0%–100%` (step 1%) | Share of a group's contacts kept within its own group. Higher values mean stronger segregation; lower values mean more bridging. |
| **Mean contacts per person** | `1–16` (step 1) | Average number of contacts per person in each group, with natural variation around that average. |
| **Contact turnover (`ω`)** | `0%–100%` (step 1%) | Share of contacts swapped between partners each step within the same tie type (`A–A`, `B–B`, `A–B`), keeping every person's contact count and cross-group mixing fixed while reducing local saturation. |
| **Initially infected** | `0%` or `0.1%–100%` | Starting prevalence at Step 0 on a logarithmic slider so small values (such as `0.2%` or `1%`) are easy to set. |
| **Per-contact acquisition risk** | `0.01%–100%` | Chance that a susceptible person acquires infection from one infectious contact in a single step. |
| **Protected slots** | `0–500` people (step 10) | Fixed intervention supply (vaccines, PrEP, or treatment slots) assigned at Step 0. |
| **Allocation rule** | `Random`, `Highest degree`, `Bridge nodes` | Who receives protection: untargeted (**Random**), most connected hubs first (**Highest degree**), or people with the most cross-group ties first (**Bridge nodes**). |
| **Blocking direction** | `In`, `Out`, `Both` | **In** protects initially uninfected recipients from acquiring infection (PrEP or vaccine). **Out** reduces onward spread preemptively across all nodes (source-control or rapid-suppression enrollment; slots on initially susceptible nodes stay latent unless infected). **Both** unlocks independent **In** and **Out** budgets, allocation rules, and effectiveness settings (colored emerald, cyan, and violet in 3D). |
| **Prevention effectiveness** | `0%–100%` (step 1%) | How strongly protection lowers per-contact transmission risk. At `100%`, protected ties cannot transmit; below `100%`, breakthrough infections remain possible. |
| **Recovery rate** | `0%–50%` per step (step 1%) | At `0%`, infection is chronic (SI). Above `0%`, infectious people recover each step with permanent immunity (SIR). |

### Understand why partial ("leaky") protection wears down under repeated exposure

On each step, every infectious contact gives an independent chance of transmission:

> **Chance of infection in one step** = `1 − (1 − effective risk)^(infectious contacts)`  
> where `effective risk = baseline per-contact risk × (1 − effectiveness)`.

Network Atlas models imperfect prevention as **leaky protection**: each protected tie has its transmission risk reduced by the effectiveness percentage, rather than making a subset of people completely immune. When someone sits in a dense cluster with many infectious contacts, even a small leftover per-contact risk compounds rapidly in a single step. Turning on **Live frontier** makes this visible: protected ties stay lit in gold whenever effectiveness is below `100%`.

The table below illustrates single-step infection probability at a `12%` baseline per-contact risk (the **Equal baseline** default):

| Active infectious contacts in one step | No protection (`0%`) | `50%` effective | `80%` effective | `100%` effective |
| ---: | ---: | ---: | ---: | ---: |
| 1 contact | 12.0% | 6.0% | 2.4% | 0.0% |
| 4 contacts | 40.0% | 21.9% | 9.3% | 0.0% |
| 8 contacts | 64.0% | 39.0% | 17.7% | 0.0% |
| 12 contacts | 78.4% | 52.4% | 25.3% | 0.0% |

### Run fair "what-if" tests and save your results

Because outbreaks involve chance, a single lucky or unlucky run can be misleading. Three habits keep comparisons clean:

- **Keep the Run seed fixed for fair comparisons:** To compare two strategies (such as random vs. highest-degree vaccination, or `50%` vs. `90%` effectiveness), leave the **Run seed** number unchanged. The simulator reuses the exact same contact network and underlying chance draws, so any drop in cases comes directly from your intervention rather than a different random draw.
- **Repeat the scenario across many runs:** Click **Repeat experiment** in the top header to run your current settings across `1–100` independent networks for `1–500` steps each. Add an optional label (up to 200 characters) to remember your arm, inspect the average infection gap and the middle 90% range (5th–95th percentile), and check whether a pattern holds consistently. Treat this range as random variation across simulated outbreaks, not a clinical confidence interval.
- **Save images and spreadsheets:** Click **Snapshot** on the playback bar to save a PNG image of the current 3D view for talks or teaching slides. Click **CSV** above the line chart to download a spreadsheet of new and cumulative infections for Group A and Group B at every step, or open **View chart data** to inspect the table on screen.

---

## Part 2: Advanced, data analysis, and GitHub

You do not need anything in this section to use Network Atlas in the browser. Read on if you analyze exported JSON files in R or Python, modify the codebase locally, or run the formal Lean 4 verification suite.

### v6 export schemas and transmission-tree reconstruction

Beyond PNG snapshots and step-level CSV trajectories, Network Atlas exports complete `version: 6` JSON records for single runs and repeated experiments. Every transmission event is logged in `infectionEvents` (`[{step, nodeId, sourceId}]`). When multiple infectious neighbors hit a susceptible node in the same step, the simulator attributes transmission to the hitting neighbor with the lowest uniform draw `u` (breaking exact 2^-32 ties by lowest `source.id`), ensuring unbiased, neighbor-order-independent transmission-tree reconstruction. Dynamic-network exports identify the step-keyed PRNG and include the initial graph in scenario exports.

| Export | UI button | Filename pattern | Contents and downstream use |
| :--- | :--- | :--- | :--- |
| **3D PNG snapshot** | `Snapshot` | `network-atlas-snapshot-seed-<seed>-step-<step>.png` | Current WebGL canvas rendered to PNG. |
| **Trajectory CSV** | `CSV` | `network-atlas-seed-<seed>.csv` | Commented `# key,value` parameter header followed by `step,new_infection_A,new_infection_B,total_infected_A,total_infected_B`. |
| **Complete scenario JSON** | `Scenario` | `network-atlas-scenario-seed-<seed>-step-<step>.json` | `version: 6` payload (`network-atlas-scenario`) with full graph edges, `initialConditions.initialEdges`, per-node protection/SIR state/risk/exposure, `infectionEvents`, `scenario.prng`, immutable `initialConditions.randomState` stream key, mean-field reference, and history. |
| **Repeated-experiment JSON** | `Download all results (JSON)` | `network-atlas-experiment-seed-<seed>-<runs>r-<steps>s.json` | `version: 6` batch (`network-atlas-repeated-experiment`, seed increment `9973`, computed in `src/experiment-worker.js`) with optional `scenario.description`, per-replicate `initialRandomState`, `protectedIds`, `finalInfectedIds`, `finalRecoveredIds`, `infectionEvents`, histories, and summary statistics. |

### Reproducibility architecture and paired counterfactuals (CRN)

```mermaid
flowchart LR
    A["Seed & Parameters"] --> B["Contact Network (mulberry32)"]
    B --> C["Outbreak Steps (counter-fmix32-age-v1 / step-v1)"]
    C --> D["v6 JSON / CSV Export"]
    C --> E["3D View & Charts"]
    D --> F["Lean 4 Certifier"]
```

- **Network construction (`mulberry32(seed)`):** Each person draws an independent target degree from `Binomial(4k, 0.25)` (expectation `k`, range `0–4k`). Stubs are paired within and across groups while rejecting self-links and duplicate edges. Note that `buildNetwork` balances stub parity against Group A only; when total target stubs are odd, Group B has at least one unmatched stub (`sum(degreeTarget) = 2|E| + unmatched`).
- **Outbreak draws (`counter-fmix32-age-v1` / `counter-fmix32-step-v1`):** Transmissions and recoveries use a stateless counter-based PRNG (iterative Murmur3 `fmix32`), where `streamKey = (seed ^ 0x9e3779b9) >>> 0` is stored in `initialConditions.randomState` (and `replicates[i].initialRandomState`). Static runs (`edgeChurn = 0`) key transmissions on infection age (`counter-fmix32-age-v1`); dynamic-edge runs (`edgeChurn > 0`) key transmissions on step index (`counter-fmix32-step-v1`) alongside exogenous, degree- and mixing-preserving double-edge swaps (`DOMAIN_REW`). Because draws and edge swaps never depend on infection history, changing `protectionBudget`, `protectionEffectiveness`, `pA`/`pB`, or `recoveryRate` on a fixed seed preserves strict Common Random Numbers (CRN) and pathwise monotonicity in both SI and SIR modes.

### Local development and unit tests

Requires Node.js and npm. Clone the repository to inspect or edit presets in `src/model.js`, run the 36 Node unit tests, or build the production Vite bundle:

```bash
git clone https://github.com/antoniofl0res/network-atlas.git
cd network-atlas
npm ci
npm test      # 36 Node unit tests (tests/model.test.js)
npm run dev   # Local Vite dev server
npm run build # Production bundle in dist/
```

### Zero-dependency Lean 4 certifier

Network Atlas includes a zero-dependency Lean 4 reference engine (`certifier/`, pinned to `leanprover/lean4:v4.37.1`, `packages = []`) that checks universal structural and monotonicity invariants and performs bit-exact differential replay of `v1–v6` exports (requires `elan`):

```bash
cd certifier && lake build && cd ..
node certifier/ci-verify.mjs
```

- **CLI subcommands:** `certify-scenario`, `certify-experiment`, `certify-csv`, `certify-replay`, and `certify-experiment-replay` (legacy `v1–v4` exports remain replay-compatible, with `protectionEffectiveness` defaulting to `1.0`).
- **Exit codes:** `0` = certified pass; `1` = certified fail (invariant violation or degenerate input); `2` = CLI, IO, or parse error.
- **Verification scope:** Checks universal conservation and monotonicity invariants in Lean 4 core plus bit-exact replay on tested and exported runs, with explicit `NaN`/`Inf` rejection and `<= 1e-12` boundary-draw monitoring. This is dataset-relative bit-exact replay rather than a proved Lean-to-JavaScript `Float64` equivalence theorem, and excludes the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Methodological limits

> Built for exploration, not outbreak forecasting: group labels represent model categories rather than biological attributes, raw group gaps do not identify their own cause, and network outcomes are statistically dependent so ordinary individual-level confidence intervals can mislead.

Network Atlas models either a static contact network (`ω = 0`) or exogenous, degree- and mixing-preserving contact turnover (`ω > 0`) with fixed `t = 0` protection allocation; it omits endogenous partner changes, latent/exposed stages, time-varying adherence or dynamic uptake, testing and contact-tracing delays, and empirical demographic calibration.

## License

Copyright (C) 2026 Antonio Flores. Licensed under the GNU General Public License v3.0 (`GPL-3.0-only`).
