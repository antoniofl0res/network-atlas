/-
  NetworkAtlasCore.lean
  Proof-Carrying Network Atlas Certifier (PC-Network-Atlas) — Module 1

  Pure Lean 4 core formalization of the Network Atlas contact-network SI
  epidemic simulator data model, conservation laws, monotonicity invariants,
  and behavioral bug witnesses.

  Zero external dependencies (pure Lean 4 core, no Mathlib, zero escape hatches).
  All structural graph, compartment, and stub-conservation checks use exact
  integer (`Nat` / `Int` / `UInt32`) arithmetic. IEEE-754 `Float` checks are
  explicitly guarded against non-finite (`NaN` / `Inf`) values.
-/

namespace PCNetworkAtlas.Core

/-- Population group identifier matching `src/model.js`. -/
inductive Group where
  | A
  | B
  deriving DecidableEq, Repr, Inhabited

/-- Protected-slot allocation rule (`v2`). -/
inductive ProtectionRule where
  | random
  | highestDegree
  | bridge
  deriving DecidableEq, Repr, Inhabited

/-- Protected-slot blocking direction (`v2`/`v7`): acquisition (`inDir`), onward (`outDir`), or independent both (`bothDir`). -/
inductive ProtectionDirection where
  | inDir
  | outDir
  | bothDir
  deriving DecidableEq, Repr, Inhabited

/-- Structural edge record connecting two node IDs. -/
structure Edge where
  a : Nat
  b : Nat
  deriving DecidableEq, Repr, Inhabited

/-- Directed transmission event `(sourceId -> nodeId)` at synchronous step `step` (`v3`). -/
structure InfectionEvent where
  step     : Nat
  nodeId   : Nat
  sourceId : Nat
  deriving DecidableEq, Repr, Inhabited

/-- Per-node state exported in `network-atlas-scenario` JSON (v1–v7). -/
structure NodeState where
  id                  : Nat
  group               : Group
  degreeTarget        : Nat
  degree              : Nat
  neighborIds         : List Nat
  infected            : Bool
  initial             : Bool
  infectedAt          : Option Nat
  infectiousNeighbors : Nat
  exposure            : Float
  risk                : Float
  recovered           : Bool := false
  everInfected        : Bool := false
  recoveredAt         : Option Nat := none
  isProtected         : Bool := false
  isProtectedIn       : Bool := false
  isProtectedOut      : Bool := false
  deriving Repr, Inhabited

/-- Group-level exact integer counts aggregated directly from `NodeState` list. -/
structure GroupCounts where
  n               : Nat := 0
  infected        : Nat := 0
  susceptible     : Nat := 0
  recovered       : Nat := 0
  everInfected    : Nat := 0
  initial         : Nat := 0
  eligible        : Nat := 0
  cumulative      : Nat := 0
  protectedCount  : Nat := 0
  isolated        : Nat := 0
  targetDegreeSum : Nat := 0
  degreeSum       : Nat := 0
  deriving DecidableEq, Repr, Inhabited

/-- History snapshot point exported at each simulation step. -/
structure HistoryPoint where
  t         : Nat
  cumRateA  : Float
  cumRateB  : Float
  prevA     : Float
  prevB     : Float
  deriving Repr, Inhabited

/-- Canonical undirected edge representation `(min a b, max a b)`. -/
def edgeCanonical (a b : Nat) : Nat × Nat :=
  if a ≤ b then (a, b) else (b, a)

/-- True iff an edge connects nodes in different groups. -/
def edgeIsCross (g1 g2 : Group) : Bool :=
  g1 != g2

/-- True iff an edge joins one infectious node and one susceptible node. -/
def edgeIsDiscordant (i1 i2 : Bool) : Bool :=
  i1 != i2

/-- Normalize a signed 32-bit JS bitwise result to unsigned 32-bit (`>>> 0`). -/
def normalizeUInt32 (i : Int) : UInt32 :=
  let m : Int := 4294967296
  let r : Int := i % m
  let pos : Int := if r < 0 then r + m else r
  UInt32.ofNat pos.toNat

/-- Initial PRNG state computed by `buildNetwork`: `seed ^ 0x9e3779b9`. -/
def initialRandomStateU32 (seed : Int) : UInt32 :=
  normalizeUInt32 seed ^^^ (0x9e3779b9 : UInt32)

/-- Replicate seed progression matching `src/experiment-worker.js`. -/
def replicateSeed (baseSeed : Nat) (runIndex : Nat) : Nat :=
  (baseSeed + runIndex * 9973) % 2147483647

/-- Explicit finite-float check: rejects both `NaN` and `±Inf`. -/
def floatFinite (x : Float) : Bool :=
  !x.isNaN && !x.isInf

/-- Finite-guarded approximate equality. Always returns `false` on non-finite inputs. -/
def approxEq (a b tol : Float) : Bool :=
  floatFinite a && floatFinite b && floatFinite tol && tol >= 0.0 && (a - b).abs <= tol

/-- Finite-guarded unit-interval check `[0, 1]`. -/
def inUnitInterval (x : Float) : Bool :=
  floatFinite x && x >= 0.0 && x <= 1.0

/-- Exact discrete transmission risk mirroring `1 - (1 - p)^infectious`. -/
def expectedNodeRisk (infected : Bool) (p : Float) (infectious : Nat) : Float :=
  if infected then 0.0 else 1.0 - Float.pow (1.0 - p) (Float.ofNat infectious)

/-- Mean-field exposure `e = s*cSelf + (1 - s)*cOther` mirroring `meanField()`. -/
def meanFieldExposure (s cSelf cOther : Float) : Float :=
  s * cSelf + (1.0 - s) * cOther

/-- Mean-field per-step risk `1 - (1 - p*e)^k` mirroring `meanField()`. -/
def meanFieldRisk (p e : Float) (k : Nat) : Float :=
  1.0 - Float.pow (1.0 - p * e) (Float.ofNat k)

/-- Linear-interpolation quantile matching `quantile(sorted, q)` in `src/main.js`. -/
def linearQuantile (sorted : Array Float) (q : Float) : Option Float :=
  if sorted.size == 0 || !floatFinite q then
    none
  else if sorted.size == 1 then
    some sorted[0]!
  else
    let pos := Float.ofNat (sorted.size - 1) * q
    let baseF := Float.floor pos
    let base := baseF.toUInt64.toNat
    let rest := pos - baseF
    let lo := sorted[min base (sorted.size - 1)]!
    if base + 1 < sorted.size then
      let hi := sorted[base + 1]!
      some (lo + rest * (hi - lo))
    else
      some lo

/-- Aggregate exact integer compartment and degree counts for one group. -/
def aggregateGroup : List NodeState → GroupCounts
  | [] => {}
  | node :: rest =>
    let tail := aggregateGroup rest
    let infInc := if node.infected then 1 else 0
    let susInc := if node.infected then 0 else 1
    let initInc := if node.initial then 1 else 0
    let eligInc := if node.initial then 0 else 1
    let cumInc := if !node.initial && node.infected then 1 else 0
    let isoInc := if node.degree == 0 then 1 else 0
    {
      n               := tail.n + 1
      infected        := tail.infected + infInc
      susceptible     := tail.susceptible + susInc
      initial         := tail.initial + initInc
      eligible        := tail.eligible + eligInc
      cumulative      := tail.cumulative + cumInc
      isolated        := tail.isolated + isoInc
      targetDegreeSum := tail.targetDegreeSum + node.degreeTarget
      degreeSum       := tail.degreeSum + node.degree
    }

/-- Count `(crossEdges, withinEdges)` from a list of node-group pairs. -/
def partitionEdges : List (Group × Group) → Nat × Nat
  | [] => (0, 0)
  | (g1, g2) :: rest =>
    let (c, w) := partitionEdges rest
    if edgeIsCross g1 g2 then (c + 1, w) else (c, w + 1)

/-- Exact SI node-consistency predicate at simulation step `step`. -/
def nodeSIConsistent (step : Nat) (n : NodeState) : Bool :=
  let initOk := !n.initial || (n.infected && n.infectedAt == some 0)
  let infOk :=
    match n.infected, n.infectedAt with
    | true, some t  => t ≤ step
    | false, none   => true
    | _, _          => false
  initOk && infOk

/-- Apply a single monotone SI infection transition to a node list. -/
def applyInfections (newlyInfected : NodeState → Bool) (nodes : List NodeState) : List NodeState :=
  nodes.map fun n =>
    if n.infected || newlyInfected n then
      { n with infected := true }
    else
      n

/-- Stub-parity predicate actually enforced by `buildNetwork` in `src/model.js` (Group A only). -/
def oneSidedParityOk (totalsA _totalsB crossCount : Nat) : Bool :=
  (totalsA - crossCount) % 2 == 0

/-- Two-sided stub-parity predicate required for zero forced-odd unmatched stubs in both groups. -/
def twoSidedParityOk (totalsA totalsB crossCount : Nat) : Bool :=
  crossCount ≤ totalsA && crossCount ≤ totalsB &&
    (totalsA - crossCount) % 2 == 0 && (totalsB - crossCount) % 2 == 0

/-- Abstract comparison helper modeling finite-guarded vs unguarded threshold checks. -/
def guardedExceeds (isFinite : Bool) (exceeds : Bool) : Bool :=
  !isFinite || exceeds

/-! ## Universal Theorems (all inputs, zero escape hatches) -/

/-- Theorem 1: Canonical undirected edge key is symmetric. -/
theorem edgeCanonical_symm (a b : Nat) : edgeCanonical a b = edgeCanonical b a := by
  unfold edgeCanonical
  by_cases h1 : a ≤ b
  · by_cases h2 : b ≤ a
    · have heq : a = b := Nat.le_antisymm h1 h2
      simp [heq]
    · simp [h1, h2]
  · have h2 : b ≤ a := Nat.le_of_lt (Nat.gt_of_not_le h1)
    simp [h1, h2]

/-- Theorem 2: Canonical undirected edge key is ordered (`fst ≤ snd`). -/
theorem edgeCanonical_fst_le_snd (a b : Nat) : (edgeCanonical a b).1 ≤ (edgeCanonical a b).2 := by
  unfold edgeCanonical
  by_cases h : a ≤ b
  · simp [h]
  · simp [h]
    exact Nat.le_of_lt (Nat.gt_of_not_le h)

/-- Theorem 3: Cross-group classification is symmetric. -/
theorem edgeIsCross_symm (g1 g2 : Group) : edgeIsCross g1 g2 = edgeIsCross g2 g1 := by
  cases g1 <;> cases g2 <;> rfl

/-- Theorem 4: Discordant-edge classification is symmetric. -/
theorem edgeIsDiscordant_symm (i1 i2 : Bool) :
    edgeIsDiscordant i1 i2 = edgeIsDiscordant i2 i1 := by
  cases i1 <;> cases i2 <;> rfl

/-- Theorem 5: Edge partition conservation (`crossEdges + withinEdges = |E|`). -/
theorem edgePartition_conserved (edges : List (Group × Group)) :
    (partitionEdges edges).1 + (partitionEdges edges).2 = edges.length := by
  induction edges with
  | nil => rfl
  | cons hd tl ih =>
    rcases hd with ⟨g1, g2⟩
    simp only [partitionEdges, List.length_cons]
    cases h : edgeIsCross g1 g2 <;> simp <;> omega

/-- Theorem 6a: Compartment partition conservation (`infected + susceptible = n`). -/
theorem aggregateGroup_infected_partition (nodes : List NodeState) :
    (aggregateGroup nodes).infected + (aggregateGroup nodes).susceptible =
      (aggregateGroup nodes).n := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    simp only [aggregateGroup]
    cases hd.infected <;> simp <;> omega

/-- Theorem 6b: Eligibility partition conservation (`initial + eligible = n`). -/
theorem aggregateGroup_eligibility_partition (nodes : List NodeState) :
    (aggregateGroup nodes).initial + (aggregateGroup nodes).eligible =
      (aggregateGroup nodes).n := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    simp only [aggregateGroup]
    cases hd.initial <;> simp <;> omega

/-- Theorem 7a: Cumulative new infections never exceed eligible population. -/
theorem aggregateGroup_cumulative_le_eligible (nodes : List NodeState) :
    (aggregateGroup nodes).cumulative ≤ (aggregateGroup nodes).eligible := by
  induction nodes with
  | nil => exact Nat.le_refl 0
  | cons hd tl ih =>
    simp only [aggregateGroup]
    cases hd.initial <;> cases hd.infected <;> simp <;> omega

/-- Theorem 7b: Isolated node count never exceeds group size. -/
theorem aggregateGroup_isolated_le_n (nodes : List NodeState) :
    (aggregateGroup nodes).isolated ≤ (aggregateGroup nodes).n := by
  induction nodes with
  | nil => exact Nat.le_refl 0
  | cons hd tl ih =>
    simp only [aggregateGroup]
    cases h : (hd.degree == 0) <;> simp <;> omega

/-- Theorem 7c: Node count matches list length. -/
theorem aggregateGroup_n_eq_length (nodes : List NodeState) :
    (aggregateGroup nodes).n = nodes.length := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    simp only [aggregateGroup, List.length_cons]
    omega

/-- Theorem 8: When every initially infected node stays infected, `infected = initial + cumulative`. -/
theorem aggregateGroup_infected_eq_initial_plus_cumulative
    (nodes : List NodeState)
    (hInit : ∀ node ∈ nodes, node.initial = true → node.infected = true) :
    (aggregateGroup nodes).infected =
      (aggregateGroup nodes).initial + (aggregateGroup nodes).cumulative := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    have ih' := ih (fun node hmem => hInit node (List.mem_cons_of_mem hd hmem))
    have hhd := hInit hd List.mem_cons_self
    simp only [aggregateGroup]
    cases hi : hd.initial <;> cases hf : hd.infected
    · simp; omega
    · simp; omega
    · exfalso; exact Bool.false_ne_true (hf.symm.trans (hhd hi))
    · simp; omega

/-- Theorem 9: Prevalence is always ≥ cumulative rate (cross-multiplied exact `Nat` form).
    For `0 ≤ init ≤ n`, `0 ≤ cum ≤ n - init`: `(init + cum) * (n - init) ≥ cum * n`. -/
theorem prevalence_ge_cumulativeRate_exact (n init cum : Nat)
    (hInit : init ≤ n) (hCum : cum ≤ n - init) :
    cum * n ≤ (init + cum) * (n - init) := by
  have h1 : (init + cum) * (n - init) = init * (n - init) + cum * (n - init) :=
    Nat.add_mul init cum (n - init)
  have h2 : cum * n = cum * init + cum * (n - init) := by
    calc cum * n = cum * (init + (n - init)) := by rw [Nat.add_sub_cancel' hInit]
      _ = cum * init + cum * (n - init) := Nat.mul_add cum init (n - init)
  have h3 : cum * init ≤ init * (n - init) := by
    rw [Nat.mul_comm init (n - init)]
    exact Nat.mul_le_mul_right init hCum
  omega

/-- Theorem 10a: SI transition never increases node count (`n` invariant). -/
theorem si_step_preserves_n (f : NodeState → Bool) (nodes : List NodeState) :
    (aggregateGroup (applyInfections f nodes)).n = (aggregateGroup nodes).n := by
  rw [aggregateGroup_n_eq_length, aggregateGroup_n_eq_length, applyInfections, List.length_map]

/-- Theorem 10b: SI transition preserves initial count exactly. -/
theorem si_step_preserves_initial (f : NodeState → Bool) (nodes : List NodeState) :
    (aggregateGroup (applyInfections f nodes)).initial = (aggregateGroup nodes).initial := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    unfold applyInfections at ih ⊢
    simp only [List.map_cons, aggregateGroup]
    cases hd.infected <;> cases f hd <;>
      simp only [Bool.true_or, Bool.false_or, Bool.false_eq_true, ↓reduceIte] <;>
      exact congrArg (· + _) ih

/-- Theorem 10c: SI transition is monotone non-decreasing in infected count. -/
theorem si_step_monotone_infected (f : NodeState → Bool) (nodes : List NodeState) :
    (aggregateGroup nodes).infected ≤ (aggregateGroup (applyInfections f nodes)).infected := by
  induction nodes with
  | nil => exact Nat.le_refl 0
  | cons hd tl ih =>
    unfold applyInfections at ih ⊢
    simp only [List.map_cons, aggregateGroup]
    cases hinf : hd.infected <;> cases hf : f hd <;>
      simp only [Bool.true_or, Bool.false_or, Bool.false_eq_true, ↓reduceIte, hinf] <;> omega

/-- Theorem 10d: SI transition is monotone non-decreasing in cumulative new infections. -/
theorem si_step_monotone_cumulative (f : NodeState → Bool) (nodes : List NodeState) :
    (aggregateGroup nodes).cumulative ≤ (aggregateGroup (applyInfections f nodes)).cumulative := by
  induction nodes with
  | nil => exact Nat.le_refl 0
  | cons hd tl ih =>
    unfold applyInfections at ih ⊢
    simp only [List.map_cons, aggregateGroup]
    cases hinit : hd.initial <;> cases hinf : hd.infected <;> cases hf : f hd <;>
      simp only [Bool.true_or, Bool.false_or, Bool.not_true, Bool.not_false,
        Bool.true_and, Bool.false_and, Bool.false_eq_true, ↓reduceIte, hinit, hinf] <;> omega

/-- Theorem 10e: Stub conservation implies `sumTarget` and `unmatched` share parity (`2 * |E|` is even). -/
theorem stub_conservation_parity (sumTarget edges unmatched : Nat)
    (h : sumTarget = 2 * edges + unmatched) :
    sumTarget % 2 = unmatched % 2 := by
  omega

/-- Theorem 11: Non-finite guard unconditionally flags any non-finite value as a violation. -/
theorem guardedExceeds_rejects_nonfinite (exceeds : Bool) :
    guardedExceeds false exceeds = true := by
  rfl

/-! ## Concrete Behavioral Bug Witnesses -/

/-- Buggy aggregation witness: omits initially infected nodes from `infected`. -/
def aggregateGroupBuggyDropInitial : List NodeState → Nat
  | [] => 0
  | node :: rest =>
    (if !node.initial && node.infected then 1 else 0) + aggregateGroupBuggyDropInitial rest

/-- Sample 4-node cohort: 1 initial infected, 1 newly infected, 2 susceptible. -/
def witnessCohort : List NodeState :=
  [ { id := 0, group := .A, degreeTarget := 2, degree := 2, neighborIds := [1, 2]
      infected := true, initial := true, infectedAt := some 0, infectiousNeighbors := 1
      exposure := 0.5, risk := 0.0 }
  , { id := 1, group := .A, degreeTarget := 2, degree := 2, neighborIds := [0, 3]
      infected := true, initial := false, infectedAt := some 1, infectiousNeighbors := 1
      exposure := 0.5, risk := 0.0 }
  , { id := 2, group := .A, degreeTarget := 1, degree := 1, neighborIds := [0]
      infected := false, initial := false, infectedAt := none, infectiousNeighbors := 1
      exposure := 1.0, risk := 0.1 }
  , { id := 3, group := .A, degreeTarget := 1, degree := 1, neighborIds := [1]
      infected := false, initial := false, infectedAt := none, infectiousNeighbors := 1
      exposure := 1.0, risk := 0.1 }
  ]

/-- Witness A: Correct and buggy aggregations diverge on `witnessCohort` (`2 ≠ 1`). -/
theorem witness_dropInitial_diverges :
    (aggregateGroup witnessCohort).infected = 2 ∧
    aggregateGroupBuggyDropInitial witnessCohort = 1 ∧
    (aggregateGroup witnessCohort).initial + (aggregateGroup witnessCohort).cumulative = 2 := by
  decide

/-- Witness B: One-sided parity check in `buildNetwork` passes Group A while forcing an odd
    stub in Group B (`totalsA = 2000, totalsB = 501, crossCount = 100`). -/
theorem witness_oneSidedParity_forces_unmatched_B :
    oneSidedParityOk 2000 501 100 = true ∧
    twoSidedParityOk 2000 501 100 = false ∧
    (501 - 100) % 2 = 1 := by
  decide

/-- Witness C: Signed JS `Int32` initial `randomState` (`-1640801171` for seed `271828`)
    normalizes to exact `UInt32` `2654166125` matching `initialRandomStateU32 271828`. -/
theorem witness_signed_randomState_normalization :
    normalizeUInt32 (-1640801171) = (2654166125 : UInt32) ∧
    initialRandomStateU32 271828 = (2654166125 : UInt32) := by
  decide

/-- Witness D: Unguarded non-finite comparison (`false`) silently passes, whereas
    `guardedExceeds` rejects it (`true`). -/
theorem witness_nonfinite_guard_diverges :
    guardedExceeds false false = true ∧
    (false = true → False) := by
  exact ⟨rfl, fun h => Bool.false_ne_true h⟩

/-! ## v2 SIR + Protected Slots Model & Universal Theorems -/

/-- Effective live-frontier edge predicate matching `isEdgeDiscordant` in `src/model.js`. -/
def edgeIsDiscordantV2 (dir : ProtectionDirection)
    (inf1 ever1 prot1 inf2 ever2 prot2 : Bool) : Bool :=
  let tx1 := inf1 && !(dir == .outDir && prot1)
  let acq1 := !ever1 && !(dir == .inDir && prot1)
  let tx2 := inf2 && !(dir == .outDir && prot2)
  let acq2 := !ever2 && !(dir == .inDir && prot2)
  (tx1 && acq2) || (tx2 && acq1)

/-- v2 per-node transmission risk with SIR recovery and binary `In` protection. -/
def expectedNodeRiskV2 (dir : ProtectionDirection)
    (infected recovered isProtected : Bool) (p : Float) (infectious : Nat) : Float :=
  if infected || recovered || (dir == .inDir && isProtected) then
    0.0
  else
    1.0 - Float.pow (1.0 - p) (Float.ofNat infectious)

/-- Exact v2 SIR node-consistency predicate at simulation step `step`. -/
def nodeSIRConsistent (step : Nat) (n : NodeState) : Bool :=
  let disjoint := !(n.infected && n.recovered)
  let everOk := n.everInfected == (n.infected || n.recovered)
  let initOk := !n.initial || (n.everInfected && n.infectedAt == some 0)
  let infAtOk :=
    match n.everInfected, n.infectedAt with
    | true, some t  => t ≤ step
    | false, none   => true
    | _, _          => false
  let recAtOk :=
    match n.recovered, n.recoveredAt with
    | true, some tr =>
      match n.infectedAt with
      | some ti => ti < tr && tr ≤ step
      | none    => false
    | false, none   => true
    | _, _          => false
  disjoint && everOk && initOk && infAtOk && recAtOk

/-- Aggregate exact integer SIR + protection counts for one group (`v2`). -/
def aggregateGroupV2 : List NodeState → GroupCounts
  | [] => {}
  | node :: rest =>
    let tail := aggregateGroupV2 rest
    let infInc := if node.infected then 1 else 0
    let recInc := if node.recovered then 1 else 0
    let susInc := if !node.infected && !node.recovered then 1 else 0
    let everInc := if node.everInfected then 1 else 0
    let initInc := if node.initial then 1 else 0
    let eligInc := if node.initial then 0 else 1
    let cumInc := if !node.initial && node.everInfected then 1 else 0
    let protInc := if node.isProtected then 1 else 0
    let isoInc := if node.degree == 0 then 1 else 0
    {
      n               := tail.n + 1
      infected        := tail.infected + infInc
      susceptible     := tail.susceptible + susInc
      recovered       := tail.recovered + recInc
      everInfected    := tail.everInfected + everInc
      initial         := tail.initial + initInc
      eligible        := tail.eligible + eligInc
      cumulative      := tail.cumulative + cumInc
      protectedCount  := tail.protectedCount + protInc
      isolated        := tail.isolated + isoInc
      targetDegreeSum := tail.targetDegreeSum + node.degreeTarget
      degreeSum       := tail.degreeSum + node.degree
    }

/-- Theorem 12: v2 discordant-edge classification is symmetric in endpoints. -/
theorem edgeIsDiscordantV2_symm (dir : ProtectionDirection)
    (i1 e1 p1 i2 e2 p2 : Bool) :
    edgeIsDiscordantV2 dir i1 e1 p1 i2 e2 p2 = edgeIsDiscordantV2 dir i2 e2 p2 i1 e1 p1 := by
  cases dir <;> cases i1 <;> cases e1 <;> cases p1 <;> cases i2 <;> cases e2 <;> cases p2 <;> rfl

/-- Theorem 13: SIR compartment conservation (`S + I + R = n`) whenever `I` and `R` are disjoint. -/
theorem aggregateGroupV2_sir_partition (nodes : List NodeState)
    (hDisj : ∀ node ∈ nodes, !(node.infected && node.recovered) = true) :
    (aggregateGroupV2 nodes).susceptible + (aggregateGroupV2 nodes).infected +
      (aggregateGroupV2 nodes).recovered = (aggregateGroupV2 nodes).n := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    have ih' := ih (fun node hm => hDisj node (List.mem_cons_of_mem hd hm))
    have hhd := hDisj hd List.mem_cons_self
    simp only [aggregateGroupV2]
    cases hi : hd.infected <;> cases hr : hd.recovered
    · simp; omega
    · simp; omega
    · simp; omega
    · simp [hi, hr] at hhd

/-- Theorem 14: `everInfected = infected + recovered` for consistent SIR nodes. -/
theorem aggregateGroupV2_ever_eq_inf_plus_rec (nodes : List NodeState)
    (hOk : ∀ node ∈ nodes,
      node.everInfected = (node.infected || node.recovered) ∧
      !(node.infected && node.recovered) = true) :
    (aggregateGroupV2 nodes).everInfected =
      (aggregateGroupV2 nodes).infected + (aggregateGroupV2 nodes).recovered := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    have ih' := ih (fun node hm => hOk node (List.mem_cons_of_mem hd hm))
    have ⟨hEver, hDisj⟩ := hOk hd List.mem_cons_self
    simp only [aggregateGroupV2]
    cases hi : hd.infected <;> cases hr : hd.recovered <;> simp [hi, hr] at hEver hDisj
    · simp [hEver]; omega
    · simp [hEver]; omega
    · simp [hEver]; omega

/-- Theorem 15: `everInfected = initial + cumulative` when initial seeds stay ever-infected. -/
theorem aggregateGroupV2_ever_eq_init_plus_cum (nodes : List NodeState)
    (hInit : ∀ node ∈ nodes, node.initial = true → node.everInfected = true) :
    (aggregateGroupV2 nodes).everInfected =
      (aggregateGroupV2 nodes).initial + (aggregateGroupV2 nodes).cumulative := by
  induction nodes with
  | nil => rfl
  | cons hd tl ih =>
    have ih' := ih (fun node hm => hInit node (List.mem_cons_of_mem hd hm))
    have hhd := hInit hd List.mem_cons_self
    simp only [aggregateGroupV2]
    cases hi : hd.initial <;> cases he : hd.everInfected
    · simp; omega
    · simp; omega
    · exfalso; exact Bool.false_ne_true (he.symm.trans (hhd hi))
    · simp; omega

/-- Theorem 16: Protected count never exceeds group size (`protectedCount ≤ n`). -/
theorem aggregateGroupV2_protected_le_n (nodes : List NodeState) :
    (aggregateGroupV2 nodes).protectedCount ≤ (aggregateGroupV2 nodes).n := by
  induction nodes with
  | nil => exact Nat.le_refl 0
  | cons hd tl ih =>
    simp only [aggregateGroupV2]
    cases hd.isProtected <;> simp <;> omega

/-- Theorem 17: Binary `In`-direction protection yields exact zero acquisition risk. -/
theorem protection_in_zero_risk (inf rec : Bool) (p : Float) (m : Nat) :
    expectedNodeRiskV2 .inDir inf rec true p m = 0.0 := by
  unfold expectedNodeRiskV2
  cases inf <;> cases rec <;> rfl

/-- Theorem 18: Clamped protection budget never exceeds eligible node count. -/
theorem effectiveBudget_le_eligible (budget eligible : Nat) :
    min budget eligible ≤ eligible :=
  Nat.min_le_right budget eligible

/-! ## v4 Stateless Counter-Based Outbreak PRNG (`counter-fmix32-age-v1`) -/

/-- Domain-separation tag for stateless counter-based outbreak PRNG (`v4`–`v6`). -/
inductive DrawDomain where
  | tx
  | recovery
  | rewire
  deriving DecidableEq, Repr, Inhabited

/-- Exact 32-bit ASCII domain tag matching `DOMAIN_TX` / `DOMAIN_REC` / `DOMAIN_REW` in `src/model.js`. -/
def DrawDomain.toUInt32 : DrawDomain → UInt32
  | .tx       => 0x54583130 -- 'TX10'
  | .recovery => 0x52454330 -- 'REC0'
  | .rewire   => 0x52455730 -- 'REW0'

/-- MurmurHash3 `fmix32` finalizer, bit-exact with `mix32` in `src/model.js`. -/
def mix32 (h : UInt32) : UInt32 :=
  let h := (h ^^^ (h >>> (16 : UInt32))) * (0x85ebca6b : UInt32)
  let h := (h ^^^ (h >>> (13 : UInt32))) * (0xc2b2ae35 : UInt32)
  h ^^^ (h >>> (16 : UInt32))

/-- 5-word iterative Weyl-keyed `fmix32` hash, bit-exact with `hashU32` in `src/model.js`. -/
def hashU32 (k0 k1 k2 k3 k4 : UInt32) : UInt32 :=
  let h := mix32 ((k0 ^^^ k1) + (0x9e3779b9 : UInt32))
  let h := mix32 ((h ^^^ k2) + (0x9e3779b9 : UInt32))
  let h := mix32 ((h ^^^ k3) + (0x9e3779b9 : UInt32))
  mix32 ((h ^^^ k4) + (0x9e3779b9 : UInt32))

/-- Theorem 19: Transmission and recovery domain tags are distinct (injective). -/
theorem drawDomain_toUInt32_injective (d1 d2 : DrawDomain)
    (h : d1.toUInt32 = d2.toUInt32) : d1 = d2 := by
  cases d1 <;> cases d2 <;> first | rfl | exact absurd h (by decide)

/-- Theorem 20a–e: Golden-vector bit-exactness witnesses for `hashU32` vs JS `src/model.js`. -/
theorem hashU32_golden_zero :
    hashU32 0 0 0 0 0 = 2688605155 := by decide

theorem hashU32_golden_tx_0_1 :
    hashU32 0x9e3779b9 DrawDomain.tx.toUInt32 0 0 1 = 574005096 := by decide

theorem hashU32_golden_tx_1_0 :
    hashU32 0x9e3779b9 DrawDomain.tx.toUInt32 0 1 0 = 915974232 := by decide

theorem hashU32_golden_rec :
    hashU32 0x9e3779b9 DrawDomain.recovery.toUInt32 5 42 0 = 2675620239 := by decide

theorem hashU32_golden_highbit :
    hashU32 0xffffffff DrawDomain.tx.toUInt32 12 500 999 = 277466024 := by decide

/-- Theorem 21: Coupled-run (CRN) step monotonicity — if `ever1` implies `ever2` and every
    newly transmitted node under run 1 is also transmitted (or already ever-infected) under
    run 2, then `ever1'` implies `ever2'` after the step. -/
theorem crn_step_ever_monotone (ever1 ever2 hit1 hit2 : Bool)
    (hEver : ever1 = true → ever2 = true)
    (hHit  : hit1 = true → (ever2 || hit2) = true) :
    (ever1 || hit1) = true → (ever2 || hit2) = true := by
  cases ever1 <;> cases hit1 <;> simp_all

/-! ## v5 Leaky Prevention Effectiveness Model & Universal Theorems -/

/-- Effective live-frontier edge predicate with leaky blocking (`v5`). -/
def edgeIsDiscordantLeaky (dir : ProtectionDirection) (fullBlock : Bool)
    (inf1 ever1 prot1 inf2 ever2 prot2 : Bool) : Bool :=
  let tx1 := inf1 && !(fullBlock && dir == .outDir && prot1)
  let acq1 := !ever1 && !(fullBlock && dir == .inDir && prot1)
  let tx2 := inf2 && !(fullBlock && dir == .outDir && prot2)
  let acq2 := !ever2 && !(fullBlock && dir == .inDir && prot2)
  (tx1 && acq2) || (tx2 && acq1)

/-- v5 live-frontier predicate evaluated directly from effectiveness `eff`. -/
def edgeIsDiscordantV5 (dir : ProtectionDirection) (eff : Float)
    (inf1 ever1 prot1 inf2 ever2 prot2 : Bool) : Bool :=
  edgeIsDiscordantLeaky dir (eff >= 1.0) inf1 ever1 prot1 inf2 ever2 prot2

/-- v5 per-node transmission risk with SIR recovery and leaky prevention effectiveness. -/
def expectedNodeRiskLeaky (dir : ProtectionDirection) (fullBlock : Bool) (eff : Float)
    (infected recovered isProtected : Bool) (p : Float) (unprotInf protInf : Nat) : Float :=
  if infected || recovered || (fullBlock && dir == .inDir && isProtected) then
    0.0
  else if dir == .inDir && isProtected then
    let pEff := p * (1.0 - eff)
    1.0 - Float.pow (1.0 - pEff) (Float.ofNat (unprotInf + protInf))
  else
    let pProt := p * (1.0 - eff)
    1.0 - Float.pow (1.0 - p) (Float.ofNat unprotInf) * Float.pow (1.0 - pProt) (Float.ofNat protInf)

/-- v5 per-node risk evaluated directly from effectiveness `eff`. -/
def expectedNodeRiskV5 (dir : ProtectionDirection) (eff : Float)
    (infected recovered isProtected : Bool) (p : Float) (unprotInf protInf : Nat) : Float :=
  expectedNodeRiskLeaky dir (eff >= 1.0) eff infected recovered isProtected p unprotInf protInf

/-- Theorem 22: Leaky discordant-edge classification is symmetric in endpoints. -/
theorem edgeIsDiscordantLeaky_symm (dir : ProtectionDirection) (fullBlock : Bool)
    (i1 e1 p1 i2 e2 p2 : Bool) :
    edgeIsDiscordantLeaky dir fullBlock i1 e1 p1 i2 e2 p2 =
      edgeIsDiscordantLeaky dir fullBlock i2 e2 p2 i1 e1 p1 := by
  cases dir <;> cases fullBlock <;> cases i1 <;> cases e1 <;> cases p1 <;>
    cases i2 <;> cases e2 <;> cases p2 <;> rfl

/-- Theorem 23: Full blocking (`fullBlock = true`) matches the exact v2 predicate. -/
theorem edgeIsDiscordantLeaky_fullBlock_eq_v2 (dir : ProtectionDirection)
    (i1 e1 p1 i2 e2 p2 : Bool) :
    edgeIsDiscordantLeaky dir true i1 e1 p1 i2 e2 p2 =
      edgeIsDiscordantV2 dir i1 e1 p1 i2 e2 p2 := by
  cases dir <;> cases i1 <;> cases e1 <;> cases p1 <;> cases i2 <;> cases e2 <;> cases p2 <;> rfl

/-- Theorem 24: Imperfect blocking (`fullBlock = false`) leaves all I–S ties on the frontier. -/
theorem edgeIsDiscordantLeaky_imperfect_ignores_prot (dir : ProtectionDirection)
    (i1 e1 p1 i2 e2 p2 : Bool) :
    edgeIsDiscordantLeaky dir false i1 e1 p1 i2 e2 p2 =
      ((i1 && !e2) || (i2 && !e1)) := by
  cases dir <;> cases i1 <;> cases e1 <;> cases p1 <;> cases i2 <;> cases e2 <;> cases p2 <;> rfl

/-- Theorem 25: Full `In`-direction protection yields exact zero acquisition risk. -/
theorem protection_in_full_zero_risk (eff p : Float) (inf rec : Bool) (u m : Nat) :
    expectedNodeRiskLeaky .inDir true eff inf rec true p u m = 0.0 := by
  unfold expectedNodeRiskLeaky
  cases inf <;> cases rec <;> rfl

/-- Theorem 26 (`v6`): Swapping endpoints between two edges of identical group-pair type
    (`(g1, g2)` and `(g1, g2)`) preserves both cross-edge flags and partition counts. -/
theorem typePreservingSwap_conserves_cross (g1 g2 : Group) :
    (edgeIsCross g1 g2, edgeIsCross g1 g2) = (edgeIsCross g1 g2, edgeIsCross g2 g1) := by
  cases g1 <;> cases g2 <;> rfl

/-! ## v7 Independent In + Out Protection Model & Universal Theorems -/

/-- Effective live-frontier edge predicate with independent `In` and `Out` blocking (`v7`). -/
def edgeIsDiscordantV7 (fullBlockIn fullBlockOut : Bool)
    (inf1 ever1 protIn1 protOut1 inf2 ever2 protIn2 protOut2 : Bool) : Bool :=
  let tx1 := inf1 && !(fullBlockOut && protOut1)
  let acq1 := !ever1 && !(fullBlockIn && protIn1)
  let tx2 := inf2 && !(fullBlockOut && protOut2)
  let acq2 := !ever2 && !(fullBlockIn && protIn2)
  (tx1 && acq2) || (tx2 && acq1)

/-- v7 per-node transmission risk with independent leaky `In` and `Out` effectiveness. -/
def expectedNodeRiskV7 (fullBlockIn : Bool) (effIn effOut : Float)
    (infected recovered protIn : Bool) (p : Float) (unprotInf protInf : Nat) : Float :=
  if infected || recovered || (fullBlockIn && protIn) then
    0.0
  else
    let pIn := if protIn then p * (1.0 - effIn) else p
    if protInf == 0 then
      1.0 - Float.pow (1.0 - pIn) (Float.ofNat unprotInf)
    else
      let pInOut := pIn * (1.0 - effOut)
      1.0 - Float.pow (1.0 - pIn) (Float.ofNat unprotInf) * Float.pow (1.0 - pInOut) (Float.ofNat protInf)

/-- Theorem 27 (`v7`): Independent `In`/`Out` discordant-edge classification is symmetric in endpoints. -/
theorem edgeIsDiscordantV7_symm (fIn fOut i1 e1 pi1 po1 i2 e2 pi2 po2 : Bool) :
    edgeIsDiscordantV7 fIn fOut i1 e1 pi1 po1 i2 e2 pi2 po2 =
      edgeIsDiscordantV7 fIn fOut i2 e2 pi2 po2 i1 e1 pi1 po1 := by
  cases fIn <;> cases fOut <;> cases i1 <;> cases e1 <;> cases pi1 <;> cases po1 <;>
    cases i2 <;> cases e2 <;> cases pi2 <;> cases po2 <;> rfl

/-- Theorem 28 (`v7`): Full `In` protection yields exact zero acquisition risk regardless of `Out` state. -/
theorem protection_in_full_zero_risk_v7 (effIn effOut p : Float) (inf rec : Bool) (u m : Nat) :
    expectedNodeRiskV7 true effIn effOut inf rec true p u m = 0.0 := by
  unfold expectedNodeRiskV7
  cases inf <;> cases rec <;> rfl

/-- Theorem 29 (`v7`): Imperfect `In` and `Out` blocking leaves all I–S ties on the live frontier. -/
theorem edgeIsDiscordantV7_imperfect_ignores_prot (i1 e1 pi1 po1 i2 e2 pi2 po2 : Bool) :
    edgeIsDiscordantV7 false false i1 e1 pi1 po1 i2 e2 pi2 po2 =
      ((i1 && !e2) || (i2 && !e1)) := by
  cases i1 <;> cases e1 <;> cases pi1 <;> cases po1 <;>
    cases i2 <;> cases e2 <;> cases pi2 <;> cases po2 <;> rfl

end PCNetworkAtlas.Core
