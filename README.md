# Network Atlas

[![Deploy Network Atlas to GitHub Pages](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml)
[![Lean 4 Certifier (Advisory)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)

An interactive 3D contact-network infection simulator built to teach how starting prevalence, mixing patterns, contact heterogeneity, and per-contact transmission probability drive epidemic gaps between groups.

**Live demo:** https://antoniofl0res.github.io/network-atlas/

---

## Features

- **Five built-in scenarios** (`src/model.js`):
  - *Different starting conditions* (`mixing`)
  - *Population-proportional mixing* (`random`)
  - *Unequal contacts & transmission* (`unequal`)
  - *Equal-parameter baseline* (`equal`)
  - *High prevalence in a small group* (`minority`)
- **Heterogeneous contact networks:** Each person's target degree is drawn independently from `Binomial(4k, 0.25)` (mean `k`), wired into a simple undirected graph with reciprocal cross-group mixing.
- **Reproducible PRNG:** Seeded `mulberry32` generator with deterministic resets and up to `500` synchronous SI steps.
- **Repeated stochastic experiments:** Web Worker runner (`src/experiment-worker.js`) for up to `100` replicates × `500` steps, reporting mean gap and 5th–95th percentile intervals.
- **Inspectable exports:**
  - Trajectory **CSV** (`step,new_infection_A,new_infection_B,total_infected_A,total_infected_B`)
  - Complete **scenario JSON** (`network-atlas-scenario`, v1 — includes full graph, per-node risk/exposure, PRNG states, metrics, mean-field reference, and history)
  - **Repeated-experiment JSON** (`network-atlas-repeated-experiment`, v1 — per-replicate states, histories, and summary statistics)

## Verification

CI-verified against a zero-dependency **Lean 4** reference engine on every commit — see [`certifier/README.md`](certifier/README.md).

- **Universal invariants** proved in pure Lean 4 core (`packages = []`, pinned `leanprover/lean4:v4.37.1`, zero escape hatches): edge symmetry and partition conservation, compartment/eligibility partitions, `prevalence ≥ cumulativeRate`, SI monotonicity, stub-conservation parity, and finite-float guards.
- **Bit-exact differential replay:** Rebuilds all 5 presets and a 20-replicate × 20-step experiment from `(seed, parameters)` directly in Lean and verifies exact `UInt32` PRNG states, edges, degree targets, `infectedAt` steps, and unmatched stub counts.
- **Adversarial & error gates:** Automated checks confirm `NaN`/`Inf` rejection, empty/header-only rejection, malformed input exit codes (`2`), and named violation detection (`1`) on mutated exports.

> **Scope note:** Floating-point transmission thresholds (`1 - (1 - p)^infectious`) are verified empirically with explicit `NaN`/`Inf` rejection and `≤ 1e-12` boundary-draw monitoring. This is dataset-relative bit-exact replay plus universal structural invariants—not a proved Lean↔JavaScript `Float64` equivalence theorem—and excludes the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Local development

```bash
npm ci
npm test      # Node unit tests (tests/model.test.js)
npm run dev   # Vite dev server
npm run build # Production bundle in dist/
```

To run the Lean 4 certifier locally (requires `elan`):

```bash
cd certifier && lake build && cd ..
node certifier/ci-verify.mjs
```

## Known modeling notes

- `initialConditions.randomState` stores the signed 32-bit JS result of `seed ^ 0x9e3779b9`, whereas `current.randomState` / `finalRandomState` stores the unsigned `>>> 0` value. Both represent the same 32 bits.
- `buildNetwork` balances stub parity against Group A only; when total target stubs are odd, Group B has at least one unmatched stub (`sum(degreeTarget) = 2|E| + unmatched`).

## License

Copyright (C) 2026 Antonio Flores. Licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`). See [NOTICE](NOTICE).
