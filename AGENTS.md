# Agent instructions for Network Atlas

Network Atlas is a deterministic, two-group stochastic SI/SIR contact-network simulator (`src/model.js`, schema v7) with an interactive 3D web interface, a headless Node.js experiment CLI, and a zero-dependency Lean 4 certifier.

## 1. Repository overview and architecture

| Path | Role |
| :--- | :--- |
| `src/model.js` | Single source of truth for the simulation engine (`SCHEMA_VERSION = 7`): `PRESETS`, `DEFAULT_INTERVENTION`, PRNGs (`mulberry32`, `hashU32`/`uniformDraw`), `balanceMixing`, `buildNetwork`, `rewireEdges`, `updateRisks`, `stepOutbreak`, `resetOutbreak`, `getMetrics`, `snapshot`, and `meanField`. |
| `src/experiment-worker.js` | Web Worker runner used by the browser UI for repeated experiments (capped at `100` replicates × `500` steps, `seedStride = 9973`). |
| `src/main.js` | Interactive UI controller, parameter controls, Chart.js plots, worker orchestration, and v7 CSV/JSON exports. |
| `src/scene.js` | Three.js WebGL 3D renderer (`NetworkScene`), protection rings (`In`, `Out`, `In+Out`), recovery styling, and live frontier edge rendering. |
| `scripts/run-experiment.mjs` | Zero-dependency ESM headless CLI (`Node >= 18`) for batch experiments, counterfactual comparisons, parameter sweeps, and Lean-certifiable v7 exports. |
| `examples/experiment.json` | Example multi-arm experiment config for `scripts/run-experiment.mjs`. |
| `tests/model.test.js` | Node unit tests covering model logic, presets, PRNG determinism, mixing, protection modes, SIR recovery, and dynamic edges. |
| `tests/run-experiment.test.js` | Node unit tests covering `scripts/run-experiment.mjs` CLI behavior, validation, CRN guards, comparisons, and certifiable exports. |
| `tests/browser-verify.mjs` | Playwright browser verification suite run against `vite preview` in CI (`.github/workflows/ci-build-and-browser.yml`). |
| `certifier/` | Zero-dependency Lean 4 (`leanprover/lean4:v4.37.1`) verifier and differential replay engine (`NetworkAtlasCore.lean`, `NetworkAtlasReplay.lean`, `JsonLite.lean`, `NetworkAtlasCertifier.lean`, `ci-verify.mjs`). |

## 2. Critical invariants and verification gates

When modifying code, preserve these core invariants:

- **Mixing reciprocity:** Expected cross-group stubs must match between groups: `|nA * kA * (1 - sA) - nB * kB * (1 - sB)| <= 1e-6`. All five built-in presets satisfy this exactly. If you override degrees or mixing in an experiment, pass `balanceMixing: "A"` or `"B"` so `src/model.js`'s `balanceMixing(params, driver)` restores reciprocity.
- **CRN coupling & PRNG regimes:**
  - Network construction, degree draws, initial seeding, and single-direction protection allocation use `mulberry32(seed)`.
  - In `protectionDirection: "both"`, `In` and `Out` slot allocations use decoupled streams: `mulberry32((seed ^ DOMAIN_PROT_IN) >>> 0)` and `mulberry32((seed ^ DOMAIN_PROT_OUT) >>> 0)`.
  - Outbreak stream key is `(seed ^ 0x9e3779b9) >>> 0`.
  - Static outbreaks (`edgeChurn = 0`) use `counter-fmix32-age-v1` (keyed on infection age); dynamic-edge outbreaks (`edgeChurn > 0`) use `counter-fmix32-step-v1` (step-keyed transmissions plus exogenous `DOMAIN_REW` double-edge swaps). Never compare arms across different `edgeChurn > 0` regimes or mismatched population/network parameters as CRN-paired.
- **Conservation & monotonicity:** Preserve `S + I + R = n`, `everInfected = I + R = initial + cumulative`, edge symmetry, stub-conservation parity, finite-float guarantees (`NaN`/`Inf`-free), and pathwise CRN monotonicity.

Required checks after code changes:

```bash
npm test                                      # node --test tests/model.test.js tests/run-experiment.test.js
npm run build                                 # Vite production bundle in dist/
```

For UI, layout, or rendering changes, also run the Playwright suite against a local preview server (matching `.github/workflows/ci-build-and-browser.yml`):

```bash
npx vite preview --host 127.0.0.1 --port 7100 --strictPort &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT
TEST_URL=http://127.0.0.1:7100 node tests/browser-verify.mjs
```

For changes to `src/model.js`, export schemas, PRNGs, or `certifier/`, also verify Lean 4 parity (requires `elan`):

```bash
cd certifier && lake build && cd ..
node certifier/ci-verify.mjs
```

## 3. When to use the CLI vs. the browser

- **Use `scripts/run-experiment.mjs` (default):** Batch experiments, multi-arm counterfactual comparisons, sensitivity sweeps, reproducible replications, and generating Lean-certifiable v7 exports. Requires Node.js >= 18 with zero external runtime dependencies.
- **Use the browser (`npm run dev` or GitHub Pages):** Interactive exploration, visual inspection, 3D layout/ring verification, or Playwright UI checks (`tests/browser-verify.mjs`).

## 4. Running experiments with `scripts/run-experiment.mjs`

Run directly with Node or via `npm run experiment -- <flags>`. Pass a JSON config file or `-` for stdin.

### CLI flags

| Flag | Description |
| :--- | :--- |
| `-c, --config <path\|->` | JSON config file path, or `-` to read JSON from stdin. |
| `-o, --out <path>` | Write JSON output to file instead of stdout. |
| `--summary-only` | Omit `replicates` arrays even when `includeReplicates: true`. |
| `--export-certifiable <dir>` | Write one Lean-4-certifiable v7 `network-atlas-repeated-experiment` JSON file per arm to `<dir>/<armId>.json` (requires `seedStride === 9973` and `baseSeed >= 0`). |
| `-h, --help` | Show CLI usage and an example config. |

### Common commands

```bash
# Run the example experiment and print compact summary JSON to stdout
npm run experiment -- --config examples/experiment.json --summary-only

# Save full output (including per-replicate data if includeReplicates: true)
node scripts/run-experiment.mjs --config examples/experiment.json --out results.json

# Export per-arm v7 files suitable for Lean 4 replay certification
node scripts/run-experiment.mjs --config examples/experiment.json --summary-only --export-certifiable ./cert-exports

# Pipe an inline experiment via stdin (comparing single-direction and dual-direction protection)
cat << 'EOF' | node scripts/run-experiment.mjs --config - --summary-only
{
  "name": "Protection direction comparison",
  "preset": "caregiverBridge",
  "baseParams": { "edgeChurn": 0.1 },
  "balanceMixing": false,
  "runs": 40,
  "steps": 120,
  "baseSeed": 1,
  "seedStride": 9973,
  "checkpoints": [40, 80, 120],
  "baselineArm": "baseline",
  "arms": [
    { "id": "baseline", "label": "No protection", "params": { "protectionBudget": 0 } },
    {
      "id": "in_bridge",
      "label": "In-blocking (bridge)",
      "params": {
        "protectionDirection": "in",
        "protectionBudget": 60,
        "protectionRule": "bridge",
        "protectionEffectiveness": 0.85
      }
    },
    {
      "id": "both_split",
      "label": "In + Out split",
      "params": {
        "protectionDirection": "both",
        "protectionInBudget": 30,
        "protectionInRule": "highest-degree",
        "protectionInEffectiveness": 0.85,
        "protectionOutBudget": 30,
        "protectionOutRule": "bridge",
        "protectionOutEffectiveness": 0.85
      }
    }
  ]
}
EOF
```

### Configuration JSON fields

Unknown top-level keys and unknown arm keys are rejected (fail fast).

| Field | Type / Default | Rules |
| :--- | :--- | :--- |
| `name` | string (optional) | Human-readable experiment name. |
| `preset` | string (optional) | One of `measlesPocket`, `caregiverBridge`, `mpoxTail`, `hivCore`, `equal`. |
| `baseParams` | object (optional) | Shared parameter overrides applied on top of `preset`. |
| `balanceMixing` | `false \| "A" \| "B"` (default `false`) | Applies `balanceMixing(params, driver)` from `src/model.js` to each arm's merged params. |
| `runs` | integer >= 1 (default `30`) | Number of replicates per arm. |
| `steps` | integer >= 1 (default `50`) | Simulation steps per replicate. Values `> 500` run with a warning in `warnings`. |
| `baseSeed` | finite integer (default `1`) | Starting seed. Must be `>= 0` when using `--export-certifiable`. |
| `seedStride` | finite integer (default `9973`) | Replicate `r` (0-indexed) uses `((baseSeed + r * seedStride) % 2147483647 + 2147483647) % 2147483647`. Must be `9973` when using `--export-certifiable`. |
| `checkpoints` | integer[] (optional) | Step numbers in `[1, steps]`; deduplicated, sorted, and always includes `steps`. |
| `baselineArm` | string (optional) | Must match an `arm.id`. Enables paired counterfactual comparisons for all other arms against this baseline. |
| `includeReplicates` | boolean (default `false`) | Include per-replicate arrays in output (overridden by `--summary-only`). |
| `arms` | array (required, non-empty) | Entries of `{ id?, label?, params? }` with unique `id`s. Params merge as `preset -> baseParams -> arm.params`. |

## 5. Model parameter reference

### Built-in presets (`PRESETS` in `src/model.js`)

All presets default to `DEFAULT_INTERVENTION` (zero protection budget, `edgeChurn: 0`) and differ in population/contact structure and `recoveryRate`.

| Preset ID | Scenario | `nA` / `nB` | `sA` / `sB` | `cA` / `cB` | `kA` / `kB` | `pA` / `pB` | `recoveryRate` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `measlesPocket` | Measles under-vaccinated pocket (SIR) | 800 / 200 | 0.95 / 0.80 | 0 / 0.01 | 8 / 8 | 0.003 / 0.14 | 0.08 |
| `caregiverBridge` | Respiratory caregiver–facility bridge (SIR) | 500 / 250 | 0.65 / 0.30 | 0.02 / 0 | 6 / 6 | 0.045 / 0.06 | 0.08 |
| `mpoxTail` | 2022 mpox extreme-activity tail (SIR) | 1000 / 100 | 0.97 / 0.95 | 0 / 0.03 | 2 / 12 | 0.008 / 0.012 | 0.05 |
| `hivCore` | Concentrated HIV / STI core (SI) | 1000 / 100 | 0.92 / 0.80 | 0.005 / 0.05 | 2 / 8 | 0.0005 / 0.002 | 0 |
| `equal` | Equal-parameter baseline (SI) | 420 / 140 | 0.90 / 0.70 | 0.02 / 0.02 | 6 / 6 | 0.12 / 0.12 | 0 |

### Core 10 parameters

All 10 core parameters are required after merging `preset -> baseParams -> arm.params`.

| Parameter | Units / Domain | Meaning |
| :--- | :--- | :--- |
| `nA`, `nB` | positive integers | Number of nodes in Group A and Group B (UI slider range: `10–1,000`, step `10`). |
| `sA`, `sB` | fraction in `[0, 1]` | Within-group mixing share (homophily); `1 - s` is the cross-group stub fraction. |
| `cA`, `cB` | fraction in `[0, 1]` | Initial infected prevalence per group (`Math.round(n * c)` seeded at step 0). |
| `kA`, `kB` | number `>= 0` | Target mean degree per node (independent draws from `Binomial(4k, 0.25)`). |
| `pA`, `pB` | probability in `[0, 1]` | Per-contact, per-step acquisition probability for a susceptible target node in Group A or B. |

### Intervention 12 parameters (schema v7)

| Parameter | Valid Values / Domain | Default | Meaning |
| :--- | :--- | :--- | :--- |
| `protectionDirection` | `in \| out \| both` | `in` | Blocking mode: acquisition (`in`), onward transmission (`out`), or independent dual-layer (`both`). |
| `protectionBudget` | finite number `>= 0` | `0` | Slot budget for single-direction mode (`in` or `out`), clamped to eligible nodes. |
| `protectionRule` | `random \| highest-degree \| bridge` | `random` | Allocation rule for single-direction mode (`bridge` sorts by cross-group degree desc, total degree desc, ID asc). |
| `protectionEffectiveness` | probability in `[0, 1]` | `1` | Per-contact leaky blocking effectiveness `ε` for single-direction mode (`1` = full block). |
| `protectionInBudget` | finite number `>= 0` | `0` | Acquisition-blocking slot budget when `protectionDirection === "both"` (eligible: non-initial nodes). |
| `protectionInRule` | `random \| highest-degree \| bridge` | `random` | Allocation rule for `In` layer in `both` mode (`mulberry32((seed ^ DOMAIN_PROT_IN) >>> 0)`). |
| `protectionInEffectiveness` | probability in `[0, 1]` | `1` | Leaky `In` effectiveness `ε_in` in `both` mode. |
| `protectionOutBudget` | finite number `>= 0` | `0` | Transmission-blocking slot budget when `protectionDirection === "both"` (eligible: all nodes). |
| `protectionOutRule` | `random \| highest-degree \| bridge` | `random` | Allocation rule for `Out` layer in `both` mode (`mulberry32((seed ^ DOMAIN_PROT_OUT) >>> 0)`). |
| `protectionOutEffectiveness` | probability in `[0, 1]` | `1` | Leaky `Out` effectiveness `ε_out` in `both` mode. |
| `recoveryRate` | probability in `[0, 0.5]` | `0` | Per-step `I -> R` recovery probability with permanent immunity (`0` = chronic SI). |
| `edgeChurn` | fraction in `[0, 1]` | `0` | Exogenous degree- and mixing-preserving double-edge swap rate per step (`> 0` switches outbreak PRNG to `counter-fmix32-step-v1`). |

Effective per-edge transmission probability is $p_{\text{eff}} = p_{\text{target}}(1 - \varepsilon_{\text{in}})(1 - \varepsilon_{\text{out}})$ when the respective `In`/`Out` flags are active.

**Fail-fast validation:** Unknown keys in `baseParams` or `arm.params`, invalid enums, out-of-range values, negative budgets, or missing core parameters fail immediately with a non-zero exit code. A mixing reciprocity mismatch (`|nA * kA * (1 - sA) - nB * kB * (1 - sB)| > 1e-6`) emits a warning in `warnings` suggesting `balanceMixing: "A"` or `"B"`.

## 6. Interpreting the JSON output

Top-level output object:

```
{ schemaVersion, generatedAt, elapsedMs, warnings, experiment, arms, comparisons }
```

Each entry in `arms[]` contains `{ id, label, prng, params, checkpoints }` (plus `replicates` when `includeReplicates: true` and `--summary-only` is not set). `params` is the normalized `network.params` that actually ran, and `prng` is `network.prng`.

### Arm checkpoint summaries (`arms[].checkpoints["<step>"]`)

Each checkpoint includes `step`, `window: [startStep, endStep]`, `pooled`, and `perRun`.

| Field | Meaning |
| :--- | :--- |
| `pooled.nA`, `nB`, `eligibleA`, `eligibleB` | Pooled total nodes and baseline-eligible (non-initial) nodes in Group A and Group B. |
| `pooled.protectedA`, `protectedB` | Nodes with any protection (`In`, `Out`, or both) across runs. |
| `pooled.protectedInA`, `protectedInB`, `protectedOutA`, `protectedOutB`, `protectedBothA`, `protectedBothB` | Pooled counts of nodes holding `In`, `Out`, or overlapping `In+Out` protection slots. |
| `pooled.protectedOutInitialA`, `protectedOutInitialB`, `protectedOutLatentA`, `protectedOutLatentB` | Breakdown of `Out`-protected slots assigned to initially infected (active) vs. initially susceptible (latent) nodes. |
| `pooled.newTotal`, `newA`, `newB` | Cumulative incident infections across all runs (total, Group A, Group B). |
| `pooled.chainsA`, `chainsB` | Onward secondary infections (generation 2+, where the source was not an initial seed case). |
| `pooled.bridgeBtoA`, `bridgeAtoB` | Cumulative cross-group infections (`B -> A` and `A -> B`). |
| `pooled.windowNewA`, `windowNewB`, `windowBridgeBtoA`, `windowBridgeAtoB` | Incident and cross-group infections occurring strictly within `window: [startStep, endStep]`. |
| `pooled.cumIncA`, `cumIncB` | Pooled cumulative incidence among baseline-eligible (non-initial) nodes. |
| `pooled.coverageInA`, `coverageInB` | `protectedIn / eligible` per group, bounded in `[0, 1]`. |
| `pooled.coverageOutA`, `coverageOutB` | `protectedOut / n` per group, bounded in `[0, 1]`. |
| `pooled.coverageAnyA`, `coverageAnyB` | `protected / n` per group, bounded in `[0, 1]`. |
| `perRun.newTotal`, `newA`, `newB`, `cumIncA`, `cumIncB`, `prevalenceA`, `prevalenceB`, `disparityGap` | Per-run summary statistics: `{ mean, sd, ci95, p05, p50, p95 }`, where `ci95` uses normal approximation `mean ± 1.96 * se`. |

### Paired counterfactual comparisons (`comparisons["<armId>_vs_<baselineArm>"]["<step>"]`)

| Field | Meaning |
| :--- | :--- |
| `step`, `crnMatched`, `crnMismatchReason` | CRN pairing guard checking equality of `nA, nB, sA, sB, cA, cB, kA, kB`, identical `edgeChurn > 0` PRNG regime, and per-run `eligibleAIds`/`eligibleBIds` identity. On mismatch, sets `crnMatched: false`, `personMatched: null`, and appends a warning. |
| `pooledAvertedTotal`, `pooledAvertedA`, `pooledAvertedB`, `totalReduction` | Pooled infections prevented (total, Group A, Group B) and fractional total reduction relative to `baselineArm`. |
| `slotsDeliveredArm`, `slotsDeliveredBaseline`, `incrementalSlotsDelivered` | Total slot assignments (`protectedInTotal + protectedOutTotal`) across runs in each arm and their difference (`arm - baseline`). |
| `nnt` | Incremental slot assignments per infection averted (`incrementalSlotsDelivered / pooledAvertedTotal`) when both are `> 0`; otherwise `null`. |
| `armOutperformsBaselineShare` | Fraction of matched runs where the arm had strictly fewer total infections than `baselineArm`. |
| `avertedPerRun`, `avertedAPerRun`, `avertedBPerRun` | Distribution stats for total, Group A, and Group B infections averted per run. |
| `disparityGapDeltaPerRun` | Distribution stats for `armGap - baseGap` per run (where `gap = cumIncA - cumIncB`). |
| `absDisparityGapDeltaPerRun` | Distribution stats for `\|armGap\| - \|baseGap\|` per run (negative values indicate a narrower absolute gap). |
| `naiveWithinArmEffectivenessA`, `naiveWithinArmEffectivenessB` | Unadjusted within-arm risk reduction comparing protected vs. unprotected nodes inside the intervention arm. **Confounding warning:** under risk-targeted rules (`highest-degree`, `bridge`), higher baseline exposure among protected nodes and indirect (herd) protection among unprotected peers confound this metric; report `personMatched.<group>_protected.trueRiskReduction` instead. |
| `personMatched` | Present when `crnMatched === true`. Always includes `A_protected`, `A_unprotected`, `B_protected`, `B_unprotected`. When `arm.params.protectionDirection === "both"`, also includes `A_protectedInOnly`, `A_protectedOutOnly`, `A_protectedBoth`, `B_protectedInOnly`, `B_protectedOutOnly`, `B_protectedBoth`. Each stratum reports `{ atRiskPooled, baselineCases, armCases, baselineRisk, armRisk, trueRiskReduction, avertedPerRun }`. |

## 7. Reproducibility and scope notes

- Always record `baseSeed`, `seedStride`, `runs`, `steps`, `prng`, and `schemaVersion` when citing results so another run can reproduce exact integers.
- Use `--export-certifiable <dir>` (with `seedStride: 9973` and `baseSeed >= 0`) to write per-arm v7 `network-atlas-repeated-experiment` JSON files suitable for formal replay via `certifier/.lake/build/bin/network-atlas-certifier certify-experiment-replay <file>`.
- Note on `certifier/` parity: the Lean 4 certifier verifies universal structural/monotonicity invariants and bit-exact replay on exported runs with explicit `NaN`/`Inf` rejection and `≤ 1e-12` boundary-draw monitoring, not a proved Lean↔JavaScript `Float64` equivalence theorem or the WebGL/UI layer.
- Network Atlas is built for **mechanistic exploration and policy design comparisons**, not calibrated epidemic forecasting.
