# Network Atlas

[![Deploy Network Atlas to GitHub Pages](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/deploy.yml)
[![Lean 4 Certifier (Advisory)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml/badge.svg)](https://github.com/antoniofl0res/network-atlas/actions/workflows/lean-certify.yml)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)

An interactive 3D contact-network infection simulator built to teach how starting prevalence, mixing patterns, contact heterogeneity, per-contact transmission probability, targeted protection, and recovery dynamics drive epidemic gaps between groups.

**Live demo:** https://antoniofl0res.github.io/network-atlas/

---

## Features

- **Five built-in scenarios** (`src/model.js`):
  - *Different starting conditions* (`mixing`)
  - *Population-proportional mixing* (`random`)
  - *Unequal contacts & transmission* (`unequal`)
  - *Equal-parameter baseline* (`equal`)
  - *High prevalence in a small group* (`minority`)
- **Population & contact controls:** `10–1,000` people per group (`step 10`, supporting up to `100:1` minority-group ratios), independent `Binomial(4k, 0.25)` target degrees (mean `k`), reciprocal cross-group mixing, and $\log_{10}(\%)$ sliders for both **initially infected** (`0%` + `0.1%–100%`) and **per-contact acquisition risk** (`0.01%–100%`).
- **Protected slots (Budget × Rule × Direction):**
  - **Budget:** fixed count of `0–500` protected nodes (clamped to eligible nodes).
  - **Allocation rule:** `random` (reproducible shuffle), `highest-degree` (total contacts desc, ID asc), or `bridge` (cross-group contacts desc, total degree desc, ID asc).
  - **Blocking direction:** **In** (blocks acquisition — PrEP/vaccine-like, assigned among initially susceptible people) or **Out** (blocks onward transmission — U=U/source-control-like, assigned preemptively across all nodes).
  - Rendered with emerald rings in 3D; live frontier highlights only active transmitting → acquirable ties.
- **Chronic SI or SIR recovery:** `recoveryRate` from `0%` (chronic SI, zero extra PRNG draws) up to `50%` per step (`S → I → R` with permanent immunity, muted-slate recovered nodes in 3D, and monotone cumulative ever-infected curves).
- **Reproducible PRNG & repeated experiments:** Seeded `mulberry32` generator with deterministic resets, up to `500` synchronous steps, and a Web Worker runner (`src/experiment-worker.js`) for up to `100` replicates × `500` steps reporting mean gap and 5th–95th percentile intervals.
- **Inspectable exports (`version: 3`):**
  - Trajectory **CSV** (`step,new_infection_A,new_infection_B,total_infected_A,total_infected_B`)
  - Complete **scenario JSON** (`network-atlas-scenario`, v3 — full graph, per-node protection/SIR state/risk/exposure, `infectionEvents` `[{step, nodeId, sourceId}]` transmission tree, PRNG states, metrics, mean-field reference, and history)
  - **Repeated-experiment JSON** (`network-atlas-repeated-experiment`, v3 — per-replicate states, `protectedIds`, `finalInfectedIds`, `finalRecoveredIds`, `infectionEvents`, histories, and summary statistics)

## Verification

CI-verified against a zero-dependency **Lean 4** reference engine on every commit — see [`certifier/README.md`](certifier/README.md).

- **Universal invariants** proved in pure Lean 4 core (`packages = []`, pinned `leanprover/lean4:v4.37.1`, zero escape hatches): edge symmetry and partition conservation, SI & SIR compartment conservation (`S + I + R = n`, `everInfected = I + R = initial + cumulative`), `prevalence ≥ cumulativeRate`, monotonicity, `In`-protection zero-risk, clamped budget bounds, stub-conservation parity, and finite-float guards.
- **Bit-exact differential replay (`v1`, `v2`, `v3`):** Rebuilds all 5 presets, a `1,000 vs 10` minority boundary, 4 Protection + SIR scenarios, and repeated experiments from `(seed, parameters)` directly in Lean and verifies exact `UInt32` PRNG states, edges, degree targets, `protected`, `infectedAt`, `recoveredAt`, `infectionEvents` transmission trees, and unmatched stub counts.
- **Adversarial & error gates:** Automated checks confirm `NaN`/`Inf` rejection, empty/header-only rejection, malformed input exit codes (`2`), and named violation detection (`1`) on 16 mutated exports.

> **Scope note:** Floating-point transmission and recovery thresholds are verified empirically with explicit `NaN`/`Inf` rejection and `≤ 1e-12` boundary-draw monitoring. This is dataset-relative bit-exact replay plus universal structural invariants—not a proved Lean↔JavaScript `Float64` equivalence theorem—and excludes the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Local development

```bash
npm ci
npm test      # 25 Node unit tests (tests/model.test.js)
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
- When Protected Slots or SIR recovery are active, the mean-field panel displays the **Unprotected SI baseline** for comparison against the live network.

## License

Copyright (C) 2026 Antonio Flores. Licensed under the [GNU General Public License v3.0](LICENSE) (`GPL-3.0-only`). See [NOTICE](NOTICE).
