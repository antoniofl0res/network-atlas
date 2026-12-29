# Lean 4 Certifier (`certifier/`)

Zero-dependency Lean 4 verification engine for Network Atlas (`src/model.js`).

- **Toolchain:** pinned in `lean-toolchain` (`leanprover/lean4:v4.37.1`)
- **Dependencies:** none (`lake-manifest.json` has `packages = []`)
- **Exit codes:** `0` = CERTIFIED PASS · `1` = CERTIFIED FAIL (invariant violation / degenerate input) · `2` = CLI / IO / parse error

## Modules

| File | Role |
|---|---|
| `NetworkAtlasCore.lean` | Data model, SI/SIR conservation laws, Protection/leaky-effectiveness & CRN monotonicity theorems, `hashU32` domain-injectivity & golden vectors (31 universal + 4 behavioral + 5 golden-vector witnesses) |
| `NetworkAtlasReplay.lean` | Pure Lean 4 replay of `mulberry32`, `binomialDegree`, `shuffle`, `buildNetwork`, `allocateProtection`, `v4`/`v5` infection-age counter-based leaky `stepOutbreakCounter`, and legacy `v1`–`v3` `stepOutbreakLegacy` (5 replay theorems) |
| `JsonLite.lean` | Fuel-bounded RFC 8259 JSON parser preserving exact decimal lexemes |
| `NetworkAtlasCertifier.lean` | CLI binary supporting `version: 1`, `2`, `3`, `4`, and `5` (`certify-scenario`, `certify-experiment`, `certify-csv`, `certify-replay`, `certify-experiment-replay`) |
| `ci-verify.mjs` | Cross-platform CI runner: generates fresh `v5` preset, boundary (`1000 vs 10`), Protection/Effectiveness/SIR, and coupled SI/SIR/effectiveness CRN monotonicity exports from `../src/model.js` and runs Gates 2–8 |

## Scope note

This checks **universal structural/monotonicity invariants** in Lean 4 core plus **bit-exact replay** on tested preset and exported runs (monitoring IEEE-754 boundary draws at `≤ 1e-12` and rejecting `NaN`/`Inf`). It does not claim a proved Lean↔JavaScript floating-point equivalence theorem, nor does it verify the WebGL/UI layer (`src/scene.js`, `src/main.js`).

## Local run

```bash
cd certifier
lake build
cd ..
node certifier/ci-verify.mjs
```
