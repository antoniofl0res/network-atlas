# Network Atlas

[![Deploy Network Atlas to GitHub Pages](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml)
[![Lean 4 Certifier (Advisory)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)

An interactive 3D contact-network infection simulator built to teach how starting prevalence, mixing patterns, contact heterogeneity, per-contact transmission probability, targeted protection, and recovery dynamics drive epidemic gaps between groups.

**Live demo:** https://antoniofl0res.github.io/network-atlas/

---

## Features

- **Five built-in scenarios** (`src/model.js`):
  - *Measles under-vaccinated pocket (SIR)* (`measlesPocket`)
  - *Respiratory caregiver–facility bridge (SIR)* (`caregiverBridge`)
  - *2022 mpox extreme-activity tail (SIR)* (`mpoxTail`)
  - *Concentrated HIV / STI core (SI)* (`hivCore`)
  - *Equal-parameter baseline (SI)* (`equal`)
- **Population & contact controls:** `10–1,000` people per group (`step 10`, supporting up to `100:1` minority-group ratios), independent `Binomial(4k, 0.25)` target degrees (mean `k`), reciprocal cross-group mixing, **contact turnover (`ω`)** from `0%` (static) to `100%` (exogenous, degree- and mixing-preserving double-edge swaps per step to relax local saturation), and $\log_{10}(\%)$ sliders for both **initially infected** (`0%` + `0.1%–100%`) and **per-contact acquisition risk** (`0.01%–100%`).
- **Protected slots (Budget × Rule × Direction × Effectiveness):**
  - **Budget:** fixed count of `0–500` protected nodes (clamped to eligible nodes).
  - **Allocation rule:** `random` (reproducible shuffle), `highest-degree` (total contacts desc, ID asc), or `bridge` (cross-group contacts desc, total degree desc, ID asc).
  - **Blocking direction:** **In** (reduces acquisition — PrEP/vaccine-like, assigned among initially susceptible people), **Out** (reduces onward transmission — preemptive source-control / rapid-suppression enrollment across all nodes, with active initial vs. latent susceptible counts reported), or **Both** (independent **In** and **Out** budgets, allocation rules, and effectiveness values with decoupled allocation PRNG streams).
  - **Prevention effectiveness (`ε`):** leaky per-contact protection from `0%` to `100%` (default `100%`), scaling protected edges multiplicatively to $p_{\text{eff}} = p_g(1 - \varepsilon_{\text{in}})(1 - \varepsilon_{\text{out}})$ (`100%` = complete blocking; `<100%` allows breakthrough infections/transmissions and keeps those ties on the live frontier).
  - Rendered with emerald rings in single-direction mode, or distinct emerald (`In`), cyan (`Out`), and violet (`In+Out`) rings in `Both` mode; live frontier highlights only active transmitting → acquirable ties.
- **Chronic SI or SIR recovery:** `recoveryRate` from `0%` (chronic SI, zero extra PRNG draws) up to `50%` per step (`S → I → R` with permanent immunity, muted-slate recovered nodes in 3D, and monotone cumulative ever-infected curves).
- **Reproducible PRNG & paired counterfactuals (CRN):** Network construction and initial seeding use `mulberry32(seed)`. Static outbreaks (`edgeChurn = 0`) use `counter-fmix32-age-v1` (keyed on infection age); dynamic-edge outbreaks (`edgeChurn > 0`) use `counter-fmix32-step-v1` (step-keyed transmissions + exogenous `DOMAIN_REW` double-edge swaps), preserving strict Common Random Numbers (CRN) and pathwise monotonicity across paired counterfactuals. Up to `500` synchronous steps, plus a Web Worker runner (`src/experiment-worker.js`) for up to `100` replicates × `500` steps reporting mean gap and 5th–95th percentile intervals.
- **Inspectable exports (`version: 7`):**
  - Trajectory **CSV** (`step,new_infection_A,new_infection_B,total_infected_A,total_infected_B`)
  - Complete **scenario JSON** (`network-atlas-scenario`, v7 — full graph, `initialConditions.initialEdges`, `protectedInIds`/`protectedOutIds`, per-node protection/SIR state/risk/exposure, `infectionEvents` `[{step, nodeId, sourceId}]` transmission tree, `scenario.prng` & immutable `initialConditions.randomState` stream key, metrics, mean-field reference, and history)
  - **Repeated-experiment JSON** (`network-atlas-repeated-experiment`, v7 — per-replicate `initialRandomState`, `protectedIds`, `protectedInIds`, `protectedOutIds`, `finalInfectedIds`, `finalRecoveredIds`, `infectionEvents`, histories, optional `scenario.description`, and summary statistics)

## Verification

CI-verified on every commit via both a **Vite build + Playwright browser suite** (`.github/workflows/ci-build-and-browser.yml`) and a zero-dependency **Lean 4** reference engine (`.github/workflows/lean-certify.yml`) — see [`certifier/README.md`](certifier/README.md).

- **Universal invariants** proved in pure Lean 4 core (`packages = []`, pinned `leanprover/lean4:v4.37.1`, zero escape hatches): edge symmetry and partition conservation, SI & SIR compartment conservation (`S + I + R = n`, `everInfected = I + R = initial + cumulative`), `prevalence ≥ cumulativeRate`, monotonicity, `In`-protection zero-risk, leaky `In`/`Out`/`Both` effectiveness frontier symmetry & boundary equivalence, clamped budget bounds, stub-conservation parity, `hashU32` domain-tag injectivity & golden-vector bit-exactness, CRN step monotonicity, and finite-float guards.
- **Bit-exact differential replay (`v1`–`v7`):** Rebuilds all 5 presets, a `1,000 vs 10` minority boundary, 10 Protection/Effectiveness/Both + SIR/dynamic-edge scenarios, coupled SI/SIR and effectiveness CRN monotonicity pairs, and repeated experiments from `(seed, parameters)` directly in Lean and verifies exact `UInt32` stream keys, edges, degree targets, `protected`/`protectedIn`/`protectedOut`, `infectedAt`, `recoveredAt`, `infectionEvents` transmission trees, and unmatched stub counts.
- **Adversarial & error gates:** Automated checks confirm `NaN`/`Inf` rejection, empty/header-only rejection, malformed input exit codes (`2`), and named violation detection (`1`) on 20 mutated exports.

> **Scope note:** Floating-point transmission and recovery thresholds are verified empirically with explicit `NaN`/`Inf` rejection and `≤ 1e-12` boundary-draw monitoring. This is dataset-relative bit-exact replay plus universal structural invariants—not a proved Lean↔JavaScript `Float64` equivalence theorem—and excludes the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Local development

```bash
npm ci
npm test      # Node unit tests (tests/model.test.js, tests/run-experiment.test.js)
npm run dev   # Vite dev server
npm run build # Production bundle in dist/
```

For headless batch experiments, parameter sweeps, and paired counterfactual comparisons (`scripts/run-experiment.mjs`, `examples/experiment.json`; see [`AGENTS.md`](AGENTS.md) for flags and output schema):

```bash
npm run experiment -- --config examples/experiment.json --summary-only
```

To run the Lean 4 certifier locally (requires `elan`):

```bash
cd certifier && lake build && cd ..
node certifier/ci-verify.mjs
```

## Known modeling notes

- `network.randomState` (`initialConditions.randomState` / `replicates[i].initialRandomState`) stores the unsigned 32-bit outbreak stream key `(seed ^ 0x9e3779b9) >>> 0`. Legacy `v1`–`v4` exports remain replay-compatible in the Lean 4 certifier (`protectionEffectiveness` defaults to `1.0` for `v1`–`v4`).
- Multi-source transmissions within a single step select the hitting neighbor with the smallest uniform draw `u` (breaking exact $2^{-32}$ ties by lowest `source.id`), ensuring unbiased, neighbor-order-independent `infectionEvents` source attribution.
- `buildNetwork` balances stub parity against Group A only; when total target stubs are odd, Group B has at least one unmatched stub (`sum(degreeTarget) = 2|E| + unmatched`).
- When Protected Slots or SIR recovery are active, the mean-field panel displays the **Unprotected SI baseline** for comparison against the live network.

## License

Copyright (C) 2026 Antonio Flores. Licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`). See [NOTICE](NOTICE).
