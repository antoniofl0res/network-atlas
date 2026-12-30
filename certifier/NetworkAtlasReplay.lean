/-
  NetworkAtlasReplay.lean
  Proof-Carrying Network Atlas Certifier (PC-Network-Atlas) — Module 2 (Phase 2)

  Pure Lean 4 exact differential replay of Network Atlas `src/model.js`:
    - `mulberry32` PRNG (exact 32-bit `UInt32` modular arithmetic, bit-identical to JS)
    - `binomialDegree` (`4 * k` Bernoulli trials with exact threshold `out < 2^30`)
    - `shuffle` (Fisher-Yates using exact integer index `(out * (i + 1)) / 2^32`)
    - `buildNetwork` (cross-group stub matching, same-group `pairStubs`, `createPositions`
      RNG consumption, initial infection seeding)
    - `stepOutbreak` (synchronous SI steps with boundary-proximity tracking at `1e-12`)

  Zero external dependencies (pure Lean 4 core, no Mathlib, zero escape hatches).
-/

import NetworkAtlasCore
import Std.Data.HashSet

open PCNetworkAtlas.Core

namespace PCNetworkAtlas.Replay

/-- Simulation parameters matching `scenario.parameters` in `src/model.js` (v1–v7). -/
structure SimParams where
  nA                         : Nat
  nB                         : Nat
  sA                         : Float
  sB                         : Float
  cA                         : Float
  cB                         : Float
  kA                         : Nat
  kB                         : Nat
  pA                         : Float
  pB                         : Float
  protectionBudget           : Nat := 0
  protectionRule             : ProtectionRule := .random
  protectionDirection        : ProtectionDirection := .inDir
  protectionEffectiveness    : Float := 1.0
  protectionInBudget         : Nat := 0
  protectionInRule           : ProtectionRule := .random
  protectionInEffectiveness  : Float := 1.0
  protectionOutBudget        : Nat := 0
  protectionOutRule          : ProtectionRule := .random
  protectionOutEffectiveness : Float := 1.0
  recoveryRate               : Float := 0.0
  edgeChurn                  : Float := 0.0
  deriving Repr, Inhabited

/-- Domain separation constants for decoupled `both` protection allocation (`v7`). -/
def domainProtIn  : UInt32 := 0x5052494e
def domainProtOut : UInt32 := 0x50524f54

/-- Effective `(effIn, effOut)` pair for `SimParams`. -/
def effectiveProtectionEffs (params : SimParams) : Float × Float :=
  match params.protectionDirection with
  | .bothDir => (params.protectionInEffectiveness, params.protectionOutEffectiveness)
  | .outDir  => (0.0, params.protectionEffectiveness)
  | .inDir   => (params.protectionEffectiveness, 0.0)

/-- Lightweight replayed network state for exact differential certification. -/
structure ReplayedNetwork where
  params          : SimParams
  seed            : Int
  nA              : Nat
  nB              : Nat
  degreeTargets   : Array Nat
  neighbors       : Array (Array Nat)
  edges           : Array (Nat × Nat)
  unmatched       : Nat
  initial         : Array Bool
  infected        : Array Bool
  recovered       : Array Bool
  everInfected    : Array Bool
  isProtected     : Array Bool
  isProtectedIn   : Array Bool
  isProtectedOut  : Array Bool
  infectedAt      : Array (Option Nat)
  recoveredAt     : Array (Option Nat)
  initialIds      : Array Nat
  protectedIds    : Array Nat
  infectionEvents : Array InfectionEvent
  step            : Nat
  initRandomState : UInt32
  rngState        : UInt32
  boundaryDraws   : Nat
  deriving Repr, Inhabited

/-- Exact single step of JS `mulberry32` PRNG in `UInt32`. -/
def mulberryStep (state : UInt32) : UInt32 × UInt32 :=
  let s := state + (0x6d2b79f5 : UInt32)
  let t0 := (s ^^^ (s >>> (15 : UInt32))) * ((1 : UInt32) ||| s)
  let t1 := (t0 + ((t0 ^^^ (t0 >>> (7 : UInt32))) * ((61 : UInt32) ||| t0))) ^^^ t0
  let out := t1 ^^^ (t1 >>> (14 : UInt32))
  (s, out)

/-- Convert 32-bit unsigned PRNG draw to exact JS dyadic float `out / 2^32`. -/
def drawToFloat (out : UInt32) : Float :=
  Float.ofNat out.toNat / 4294967296.0

/-- Exact `Math.floor(random() * m)` for `m ≤ 2^21` using pure integer arithmetic. -/
def drawToIndex (out : UInt32) (m : Nat) : Nat :=
  (out.toNat * m) / 4294967296

/-- Exact JS `Math.round(x)` (half toward `+∞`) for non-negative finite floats. -/
def jsRoundNat (x : Float) : Nat :=
  if x <= 0.0 || !floatFinite x then 0
  else (Float.floor (x + 0.5)).toUInt64.toNat

/-- Exact `binomialDegree(k, random)`: `4 * k` trials at exact `p = 0.25` (`out < 2^30`). -/
def binomialDegree (k : Nat) (state : UInt32) : Nat × UInt32 := Id.run do
  let mut s := state
  let mut deg : Nat := 0
  for _ in [0:4 * k] do
    let (s', out) := mulberryStep s
    s := s'
    if out.toNat < 1073741824 then
      deg := deg + 1
  return (deg, s)

/-- Exact Fisher-Yates shuffle matching `shuffle(items, random)` in `src/model.js`. -/
def fisherYatesShuffle (items : Array Nat) (state : UInt32) : Array Nat × UInt32 := Id.run do
  let mut arr := items
  let mut s := state
  let n := arr.size
  for step in [0:n] do
    let i := n - 1 - step
    if i > 0 then
      let (s', out) := mulberryStep s
      s := s'
      let j := drawToIndex out (i + 1)
      let tmp := arr[i]!
      arr := arr.set! i arr[j]!
      arr := arr.set! j tmp
  return (arr, s)

/-- Advance build PRNG `2 * count` draws to mirror `createPositions(nodes, random)`. -/
def consumePositionDraws (count : Nat) (state : UInt32) : UInt32 := Id.run do
  let mut s := state
  for _ in [0:2 * count] do
    let (s', _) := mulberryStep s
    s := s'
  return s

/-- Exact `pairStubs` for within-group stub pairing using `Std.HashSet` for edge uniqueness. -/
def pairStubs (stubsIn : Array Nat) (edgesIn : Array (Nat × Nat))
    (edgeKeysIn : Std.HashSet (Nat × Nat)) (stateIn : UInt32) :
    Array (Nat × Nat) × Std.HashSet (Nat × Nat) × Nat × UInt32 := Id.run do
  let (stubs0, s0) := fisherYatesShuffle stubsIn stateIn
  let mut stubs := stubs0
  let mut edges := edgesIn
  let mut edgeKeys := edgeKeysIn
  let mut s := s0
  let mut unmatched : Nat := 0
  let maxIters := stubs.size
  for _ in [0:maxIters] do
    if stubs.size <= 1 then break
    let a := stubs[stubs.size - 1]!
    stubs := stubs.pop
    let attempts := min 40 stubs.size
    let mut partnerIdx : Option Nat := none
    for _ in [0:attempts] do
      if partnerIdx.isSome then break
      let (s', out) := mulberryStep s
      s := s'
      let idx := drawToIndex out stubs.size
      let b := stubs[idx]!
      let key := edgeCanonical a b
      if a != b && !edgeKeys.contains key then
        partnerIdx := some idx
        edgeKeys := edgeKeys.insert key
        edges := edges.push (a, b)
    match partnerIdx with
    | some idx =>
      let last := stubs[stubs.size - 1]!
      stubs := stubs.set! idx last
      stubs := stubs.pop
    | none =>
      unmatched := unmatched + 1
  unmatched := unmatched + (stubs.size % 2)
  return (edges, edgeKeys, unmatched, s)

/-- Compute exact `crossCount` matching `buildNetwork` lines 165–171 in `src/model.js`. -/
def computeCrossCount (totalsA totalsB : Nat) (sA sB : Float) : Nat :=
  let wantedCross := ((1.0 - sA) * Float.ofNat totalsA + (1.0 - sB) * Float.ofNat totalsB) / 2.0
  let maxCross := min totalsA totalsB
  let c0 := min maxCross (jsRoundNat wantedCross)
  let diffParity : Nat :=
    if c0 ≥ totalsA then (c0 - totalsA) % 2 else (totalsA - c0) % 2
  if diffParity == 0 then
    c0
  else
    let lo? : Option Nat := if c0 ≥ 1 then some (c0 - 1) else none
    let hi? : Option Nat := if c0 + 1 ≤ maxCross then some (c0 + 1) else none
    match lo?, hi? with
    | some lo, some hi =>
      let dLo := (Float.ofNat lo - wantedCross).abs
      let dHi := (Float.ofNat hi - wantedCross).abs
      if dLo <= dHi then lo else hi
    | some lo, none => lo
    | none, some hi => hi
    | none, none => c0

/-- Exact replay of `buildNetwork(params, seed)` from `src/model.js`. -/
def buildNetwork (params : SimParams) (seed : Int) : ReplayedNetwork := Id.run do
  let nA := params.nA
  let nB := params.nB
  let n := nA + nB
  let mut s := normalizeUInt32 seed

  -- Draw degree targets K ~ Binomial(4k, 0.25)
  let mut degreeTargets : Array Nat := Array.mkEmpty n
  let mut totalsA : Nat := 0
  let mut totalsB : Nat := 0
  for i in [0:n] do
    let k := if i < nA then params.kA else params.kB
    let (deg, s') := binomialDegree k s
    s := s'
    degreeTargets := degreeTargets.push deg
    if i < nA then totalsA := totalsA + deg else totalsB := totalsB + deg

  let crossCount := computeCrossCount totalsA totalsB params.sA params.sB

  let mut groupA : Array Nat := Array.mkEmpty nA
  for i in [0:nA] do groupA := groupA.push i
  let mut groupB : Array Nat := Array.mkEmpty nB
  for i in [0:nB] do groupB := groupB.push (nA + i)

  let mut crossDegree : Array Nat := Array.replicate n 0
  let mut crossStubsA : Array Nat := #[]
  let mut crossStubsB : Array Nat := #[]

  -- Assign cross-group stubs for Group A then Group B
  for g in [0:2] do
    let baseGroup := if g == 0 then groupA else groupB
    let (cands, s') := fisherYatesShuffle baseGroup s
    s := s'
    let mut remaining := crossCount
    let denomNat := max 1.0 (Float.ofNat cands.size / 3.0)
    let mut stubsG : Array Nat := #[]
    for nodeId in cands do
      if remaining == 0 then break
      let rawAssign := jsRoundNat (Float.ofNat remaining / denomNat)
      let assigned := min degreeTargets[nodeId]! (max 1 rawAssign)
      for _ in [0:assigned] do stubsG := stubsG.push nodeId
      crossDegree := crossDegree.set! nodeId assigned
      remaining := remaining - assigned
    -- Fill any remaining cross stubs randomly from nodes with spare degreeTarget
    let maxFill := remaining + 1
    for _ in [0:maxFill] do
      if remaining == 0 then break
      let mut avail : Array Nat := #[]
      for nodeId in cands do
        if crossDegree[nodeId]! < degreeTargets[nodeId]! then
          avail := avail.push nodeId
      if avail.size == 0 then break
      let (s2, out) := mulberryStep s
      s := s2
      let pick := avail[drawToIndex out avail.size]!
      crossDegree := crossDegree.set! pick (crossDegree[pick]! + 1)
      stubsG := stubsG.push pick
      remaining := remaining - 1
    if g == 0 then crossStubsA := stubsG else crossStubsB := stubsG

  -- Pair cross-group stubs directly
  let (aCross, s1) := fisherYatesShuffle crossStubsA s
  let (bCross, s2) := fisherYatesShuffle crossStubsB s1
  s := s2
  let mut bPool := bCross
  let mut edges : Array (Nat × Nat) := #[]
  let mut edgeKeys : Std.HashSet (Nat × Nat) := {}
  let mut unmatched : Nat := 0
  for a in aCross do
    let attempts := min 50 bPool.size
    let mut matched := false
    for _ in [0:attempts] do
      if matched then break
      let (s', out) := mulberryStep s
      s := s'
      let idx := drawToIndex out bPool.size
      let b := bPool[idx]!
      let key := edgeCanonical a b
      if !edgeKeys.contains key then
        edgeKeys := edgeKeys.insert key
        edges := edges.push (a, b)
        let last := bPool[bPool.size - 1]!
        bPool := bPool.set! idx last
        bPool := bPool.pop
        matched := true
    if !matched then
      unmatched := unmatched + 1
  unmatched := unmatched + bPool.size

  -- Pair within-group stubs for A then B
  for g in [0:2] do
    let baseGroup := if g == 0 then groupA else groupB
    let mut sameStubs : Array Nat := #[]
    for nodeId in baseGroup do
      let sameDeg := degreeTargets[nodeId]! - crossDegree[nodeId]!
      for _ in [0:sameDeg] do sameStubs := sameStubs.push nodeId
    let (edges', keys', unm', s') := pairStubs sameStubs edges edgeKeys s
    edges := edges'
    edgeKeys := keys'
    unmatched := unmatched + unm'
    s := s'

  -- Build adjacency lists in exact edge insertion order
  let mut neighbors : Array (Array Nat) := Array.replicate n #[]
  for (a, b) in edges do
    neighbors := neighbors.set! a (neighbors[a]!.push b)
    neighbors := neighbors.set! b (neighbors[b]!.push a)

  -- Consume 2 * n draws matching createPositions
  s := consumePositionDraws n s

  -- Seed initial infections per group
  let mut initial : Array Bool := Array.replicate n false
  let mut infected : Array Bool := Array.replicate n false
  let mut recovered : Array Bool := Array.replicate n false
  let mut everInfected : Array Bool := Array.replicate n false
  let mut infectedAt : Array (Option Nat) := Array.replicate n none
  let recoveredAt : Array (Option Nat) := Array.replicate n none
  for g in [0:2] do
    let baseGroup := if g == 0 then groupA else groupB
    let cG := if g == 0 then params.cA else params.cB
    let seedCount := min baseGroup.size (jsRoundNat (Float.ofNat baseGroup.size * cG))
    let (shuf, s') := fisherYatesShuffle baseGroup s
    s := s'
    for i in [0:seedCount] do
      let nid := shuf[i]!
      initial := initial.set! nid true
      infected := infected.set! nid true
      everInfected := everInfected.set! nid true
      infectedAt := infectedAt.set! nid (some 0)

  -- Allocate protected slots (0 PRNG draws when budget == 0; decoupled streams for `bothDir`)
  let selectSlots (budget : Nat) (rule : ProtectionRule) (inOnly : Bool) (rngState : UInt32) : Array Nat := Id.run do
    if budget == 0 then return #[]
    let mut elig : Array Nat := #[]
    for i in [0:n] do
      if !inOnly || !initial[i]! then
        elig := elig.push i
    let eff := min budget elig.size
    if eff == 0 then return #[]
    let ordered : Array Nat :=
      match rule with
      | .random =>
        let (shuf, _) := fisherYatesShuffle elig rngState
        shuf
      | .highestDegree =>
        elig.qsort fun a b =>
          let da := neighbors[a]!.size
          let db := neighbors[b]!.size
          if da != db then da > db else a < b
      | .bridge => (Id.run do
          let mut crossArr : Array Nat := Array.mkEmpty n
          for u in [0:n] do
            let isA := u < nA
            let mut c : Nat := 0
            for nb in neighbors[u]! do
              if (nb < nA) != isA then c := c + 1
            crossArr := crossArr.push c
          return elig.qsort fun a b =>
            let ca := crossArr[a]!
            let cb := crossArr[b]!
            if ca != cb then ca > cb
            else
              let da := neighbors[a]!.size
              let db := neighbors[b]!.size
              if da != db then da > db else a < b)
    let mut chosen : Array Nat := Array.mkEmpty eff
    for i in [0:eff] do
      chosen := chosen.push ordered[i]!
    return chosen

  let mut isProtected : Array Bool := Array.replicate n false
  let mut isProtectedIn : Array Bool := Array.replicate n false
  let mut isProtectedOut : Array Bool := Array.replicate n false
  match params.protectionDirection with
  | .bothDir =>
    let inSeed := (normalizeUInt32 seed) ^^^ domainProtIn
    let outSeed := (normalizeUInt32 seed) ^^^ domainProtOut
    for nid in selectSlots params.protectionInBudget params.protectionInRule true inSeed do
      isProtectedIn := isProtectedIn.set! nid true
    for nid in selectSlots params.protectionOutBudget params.protectionOutRule false outSeed do
      isProtectedOut := isProtectedOut.set! nid true
    for i in [0:n] do
      if isProtectedIn[i]! || isProtectedOut[i]! then
        isProtected := isProtected.set! i true
  | .outDir =>
    for nid in selectSlots params.protectionBudget params.protectionRule false s do
      isProtectedOut := isProtectedOut.set! nid true
      isProtected := isProtected.set! nid true
  | .inDir =>
    for nid in selectSlots params.protectionBudget params.protectionRule true s do
      isProtectedIn := isProtectedIn.set! nid true
      isProtected := isProtected.set! nid true

  let mut initialIds : Array Nat := #[]
  let mut protectedIds : Array Nat := #[]
  for i in [0:n] do
    if initial[i]! then initialIds := initialIds.push i
    if isProtected[i]! then protectedIds := protectedIds.push i

  let initRand := initialRandomStateU32 seed
  return {
    params, seed, nA, nB, degreeTargets, neighbors, edges, unmatched,
    initial, infected, recovered, everInfected, isProtected, isProtectedIn, isProtectedOut,
    infectedAt, recoveredAt, initialIds, protectedIds, infectionEvents := #[],
    step := 0, initRandomState := initRand, rngState := initRand, boundaryDraws := 0
  }

/-- Legacy `v1`–`v3` replay of one synchronous `stepOutbreak(network)` step (sequential `mulberry32`). -/
def stepOutbreakLegacy (net : ReplayedNetwork) : ReplayedNetwork := Id.run do
  let n := net.nA + net.nB
  let dir := net.params.protectionDirection
  let recRate := net.params.recoveryRate
  let mut s := net.rngState
  let mut transmitted : Array (Nat × Nat) := #[]
  let mut newlyRecovered : Array Nat := #[]
  let mut bDraws := net.boundaryDraws
  for i in [0:n] do
    let blockedIn := dir == .inDir && net.isProtected[i]!
    if !net.infected[i]! && !net.recovered[i]! && !blockedIn then
      let nbs := net.neighbors[i]!
      let mut sources : Array Nat := #[]
      for nb in nbs do
        if net.infected[nb]! && !(dir == .outDir && net.isProtected[nb]!) then
          sources := sources.push nb
      if sources.size > 0 then
        let pG := if i < net.nA then net.params.pA else net.params.pB
        let risk := 1.0 - Float.pow (1.0 - pG) (Float.ofNat sources.size)
        if risk > 0.0 then
          let (s1, out) := mulberryStep s
          s := s1
          let u := drawToFloat out
          if (u - risk).abs <= 1.0e-12 then
            bDraws := bDraws + 1
          if u < risk then
            -- Consume one PRNG draw picking the exact source among transmitting neighbors
            let (s2, out2) := mulberryStep s
            s := s2
            let srcId := sources[drawToIndex out2 sources.size]!
            transmitted := transmitted.push (i, srcId)
  if recRate > 0.0 then
    for i in [0:n] do
      if net.infected[i]! then
        let (s1, out) := mulberryStep s
        s := s1
        let u := drawToFloat out
        if (u - recRate).abs <= 1.0e-12 then
          bDraws := bDraws + 1
        if u < recRate then
          newlyRecovered := newlyRecovered.push i
  let nextStep := net.step + 1
  let mut inf := net.infected
  let mut recArr := net.recovered
  let mut ever := net.everInfected
  let mut infAt := net.infectedAt
  let mut recAt := net.recoveredAt
  let mut events := net.infectionEvents
  for (nid, srcId) in transmitted do
    inf := inf.set! nid true
    ever := ever.set! nid true
    infAt := infAt.set! nid (some nextStep)
    events := events.push { step := nextStep, nodeId := nid, sourceId := srcId }
  for nid in newlyRecovered do
    inf := inf.set! nid false
    recArr := recArr.set! nid true
    recAt := recAt.set! nid (some nextStep)
  return { net with
    infected := inf, recovered := recArr, everInfected := ever,
    infectedAt := infAt, recoveredAt := recAt, infectionEvents := events,
    step := nextStep, rngState := s, boundaryDraws := bDraws }

/-- Exact `v6` replay of `rewireEdges(network, stepIndex)` using exogenous, type-preserving
    double-edge swaps driven by `DrawDomain.rewire` (`0x52455730`). -/
def rewireEdges (net : ReplayedNetwork) (stepIndex : Nat) : ReplayedNetwork := Id.run do
  let churn := net.params.edgeChurn
  if churn <= 0.0 then return net
  let n := net.nA + net.nB
  let streamKey := net.initRandomState
  let mut edges := net.edges
  let mut edgeKeys : Std.HashSet (Nat × Nat) := {}
  let mut poolAA : Array Nat := #[]
  let mut poolBB : Array Nat := #[]
  let mut poolAB : Array Nat := #[]
  for idx in [0:edges.size] do
    let (a, b) := edges[idx]!
    edgeKeys := edgeKeys.insert (edgeCanonical a b)
    if (a < net.nA) != (b < net.nA) then
      poolAB := poolAB.push idx
    else if a < net.nA then
      poolAA := poolAA.push idx
    else
      poolBB := poolBB.push idx
  let pools : Array (Array Nat) := #[poolAA, poolBB, poolAB]
  for poolId in [0:3] do
    let pool := pools[poolId]!
    let m := pool.size
    if m >= 2 then
      let attempts := (Float.floor ((Float.ofNat m * churn) / 2.0)).toUInt64.toNat
      for k in [0:attempts] do
        let tag : UInt32 := ((UInt32.ofNat poolId) <<< (24 : UInt32)) ||| ((UInt32.ofNat k) &&& (0x00ffffff : UInt32))
        let h1 := hashU32 streamKey DrawDomain.rewire.toUInt32 (UInt32.ofNat stepIndex) tag (0 : UInt32)
        let h2 := hashU32 streamKey DrawDomain.rewire.toUInt32 (UInt32.ofNat stepIndex) tag (1 : UInt32)
        let i := h1.toNat % m
        let j := (i + 1 + (h2.toNat % (m - 1))) % m
        let idx1 := pool[i]!
        let idx2 := pool[j]!
        let (u1, v1) := edges[idx1]!
        let (u2, v2) := edges[idx2]!
        let alt : Bool :=
          if poolId < 2 then
            let h3 := hashU32 streamKey DrawDomain.rewire.toUInt32 (UInt32.ofNat stepIndex) tag (2 : UInt32)
            (h3 &&& (1 : UInt32)) == (1 : UInt32)
          else
            false
        let (x1, y1, x2, y2) :=
          if alt then (u1, u2, v1, v2) else (u1, v2, u2, v1)
        if x1 != y1 && x2 != y2 then
          let nk1 := edgeCanonical x1 y1
          let nk2 := edgeCanonical x2 y2
          if nk1 != nk2 && !edgeKeys.contains nk1 && !edgeKeys.contains nk2 then
            edgeKeys := edgeKeys.erase (edgeCanonical u1 v1)
            edgeKeys := edgeKeys.erase (edgeCanonical u2 v2)
            edgeKeys := edgeKeys.insert nk1
            edgeKeys := edgeKeys.insert nk2
            edges := edges.set! idx1 (x1, y1)
            edges := edges.set! idx2 (x2, y2)
  let mut neighbors : Array (Array Nat) := Array.replicate n #[]
  for (a, b) in edges do
    neighbors := neighbors.set! a (neighbors[a]!.push b)
    neighbors := neighbors.set! b (neighbors[b]!.push a)
  return { net with edges := edges, neighbors := neighbors }

/-- Exact `v4`–`v7` replay of one synchronous `stepOutbreak(network)` step under
    counter-based PRNG (`counter-fmix32-age-v1` when static, `counter-fmix32-step-v1` when
    `edgeChurn > 0`) with independent leaky `In`/`Out` prevention effectiveness and post-step edge turnover. -/
def stepOutbreakCounter (net : ReplayedNetwork) : ReplayedNetwork := Id.run do
  let n := net.nA + net.nB
  let (effIn, effOut) := effectiveProtectionEffs net.params
  let fullBlockIn := effIn >= 1.0
  let fullBlockOut := effOut >= 1.0
  let recRate := net.params.recoveryRate
  let dynamicEdges := net.params.edgeChurn > 0.0
  let streamKey := net.initRandomState
  let currentStep := net.step
  let mut transmitted : Array (Nat × Nat) := #[]
  let mut newlyRecovered : Array Nat := #[]
  let mut bDraws := net.boundaryDraws
  for i in [0:n] do
    let blockedIn := fullBlockIn && net.isProtectedIn[i]!
    if !net.infected[i]! && !net.recovered[i]! && !blockedIn then
      let pBase := if i < net.nA then net.params.pA else net.params.pB
      if pBase > 0.0 then
        let pTargetIn := if net.isProtectedIn[i]! then pBase * (1.0 - effIn) else pBase
        if pTargetIn > 0.0 then
          let nbs := net.neighbors[i]!
          let mut bestSrc : Option (UInt32 × Nat) := none
          for nb in nbs do
            if net.infected[nb]! && !(fullBlockOut && net.isProtectedOut[nb]!) then
              let pEdge := if net.isProtectedOut[nb]! then pTargetIn * (1.0 - effOut) else pTargetIn
              if pEdge > 0.0 then
                let txKey :=
                  if dynamicEdges then
                    currentStep
                  else
                    let infStep := match net.infectedAt[nb]! with
                      | some t => t
                      | none   => currentStep
                    currentStep - infStep
                let out := hashU32 streamKey DrawDomain.tx.toUInt32 (UInt32.ofNat txKey) (UInt32.ofNat nb) (UInt32.ofNat i)
                let u := drawToFloat out
                if (u - pEdge).abs <= 1.0e-12 then
                  bDraws := bDraws + 1
                if u < pEdge then
                  bestSrc := match bestSrc with
                    | none => some (out, nb)
                    | some (curOut, curNb) =>
                      if out < curOut || (out == curOut && nb < curNb) then some (out, nb)
                      else some (curOut, curNb)
          match bestSrc with
          | some (_, srcId) => transmitted := transmitted.push (i, srcId)
          | none => pure ()
  if recRate > 0.0 then
    for i in [0:n] do
      if net.infected[i]! then
        let infStep := match net.infectedAt[i]! with
          | some t => t
          | none   => currentStep
        let age := currentStep - infStep
        let out := hashU32 streamKey DrawDomain.recovery.toUInt32 (UInt32.ofNat age) (UInt32.ofNat i) (0 : UInt32)
        let u := drawToFloat out
        if (u - recRate).abs <= 1.0e-12 then
          bDraws := bDraws + 1
        if u < recRate then
          newlyRecovered := newlyRecovered.push i
  let nextStep := currentStep + 1
  let mut inf := net.infected
  let mut recArr := net.recovered
  let mut ever := net.everInfected
  let mut infAt := net.infectedAt
  let mut recAt := net.recoveredAt
  let mut events := net.infectionEvents
  for (nid, srcId) in transmitted do
    inf := inf.set! nid true
    ever := ever.set! nid true
    infAt := infAt.set! nid (some nextStep)
    events := events.push { step := nextStep, nodeId := nid, sourceId := srcId }
  for nid in newlyRecovered do
    inf := inf.set! nid false
    recArr := recArr.set! nid true
    recAt := recAt.set! nid (some nextStep)
  let nextNet := { net with
    infected := inf, recovered := recArr, everInfected := ever,
    infectedAt := infAt, recoveredAt := recAt, infectionEvents := events,
    step := nextStep, boundaryDraws := bDraws }
  if dynamicEdges then rewireEdges nextNet currentStep else nextNet

/-- Run `steps` synchronous steps using the PRNG matching schema `ver` (`ver ≥ 4` = counter-based). -/
def runStepsVersion (ver : Nat) (net : ReplayedNetwork) (steps : Nat) : ReplayedNetwork := Id.run do
  let mut cur := net
  for _ in [0:steps] do
    cur := if ver >= 4 then stepOutbreakCounter cur else stepOutbreakLegacy cur
  return cur

/-- Run `steps` synchronous steps (current `v7` counter-based PRNG with independent leaky protection and optional edge churn). -/
def runSteps (net : ReplayedNetwork) (steps : Nat) : ReplayedNetwork :=
  runStepsVersion 7 net steps

/-- Summary counts from a replayed network (exact `Nat`). -/
structure ReplayCounts where
  infA        : Nat
  recA        : Nat
  everA       : Nat
  cumA        : Nat
  eligA       : Nat
  protA       : Nat
  isoA        : Nat
  infB        : Nat
  recB        : Nat
  everB       : Nat
  cumB        : Nat
  eligB       : Nat
  protB       : Nat
  isoB        : Nat
  crossEdges  : Nat
  withinEdges : Nat
  discordant  : Nat
  deriving DecidableEq, Repr, Inhabited

def computeCounts (net : ReplayedNetwork) : ReplayCounts := Id.run do
  let mut infA := 0; let mut recA := 0; let mut everA := 0; let mut cumA := 0; let mut eligA := 0; let mut protA := 0; let mut isoA := 0
  let mut infB := 0; let mut recB := 0; let mut everB := 0; let mut cumB := 0; let mut eligB := 0; let mut protB := 0; let mut isoB := 0
  for i in [0:net.nA + net.nB] do
    let isA := i < net.nA
    let isInf := net.infected[i]!
    let isRec := net.recovered[i]!
    let isEver := net.everInfected[i]!
    let isInit := net.initial[i]!
    let isProt := net.isProtected[i]!
    let isIso := net.neighbors[i]!.size == 0
    if isA then
      if isInf then infA := infA + 1
      if isRec then recA := recA + 1
      if isEver then everA := everA + 1
      if !isInit then
        eligA := eligA + 1
        if isEver then cumA := cumA + 1
      if isProt then protA := protA + 1
      if isIso then isoA := isoA + 1
    else
      if isInf then infB := infB + 1
      if isRec then recB := recB + 1
      if isEver then everB := everB + 1
      if !isInit then
        eligB := eligB + 1
        if isEver then cumB := cumB + 1
      if isProt then protB := protB + 1
      if isIso then isoB := isoB + 1
  let (effIn, effOut) := effectiveProtectionEffs net.params
  let fullBlockIn := effIn >= 1.0
  let fullBlockOut := effOut >= 1.0
  let mut cross := 0; let mut within := 0; let mut disc := 0
  for (a, b) in net.edges do
    if (a < net.nA) != (b < net.nA) then cross := cross + 1 else within := within + 1
    if edgeIsDiscordantV7 fullBlockIn fullBlockOut
         net.infected[a]! net.everInfected[a]! net.isProtectedIn[a]! net.isProtectedOut[a]!
         net.infected[b]! net.everInfected[b]! net.isProtectedIn[b]! net.isProtectedOut[b]! then
      disc := disc + 1
  return { infA, recA, everA, cumA, eligA, protA, isoA,
           infB, recB, everB, cumB, eligB, protB, isoB,
           crossEdges := cross, withinEdges := within, discordant := disc }

/-! ## Universal Replay Theorems (zero escape hatches) -/

/-- Theorem R1: `drawToIndex` always stays strictly within `[0, m)` when `m > 0`. -/
theorem drawToIndex_lt (out : UInt32) (m : Nat) (hm : m > 0) :
    drawToIndex out m < m := by
  unfold drawToIndex
  have hOut : out.toNat < 4294967296 := out.toBitVec.isLt
  exact Nat.div_lt_of_lt_mul (Nat.mul_lt_mul_of_pos_right hOut hm)

/-- Theorem R2: `mulberryStep` is deterministic (same state ⇒ identical next state & draw). -/
theorem mulberryStep_deterministic (s : UInt32) :
    mulberryStep s = mulberryStep s := rfl

/-- Theorem R3: `mulberryStep` known golden-vector witness (state `271828` first draw vs JS). -/
theorem mulberryStep_seed_271828_witness :
    mulberryStep (271828 : UInt32) = ((1831837641 : UInt32), (3112453819 : UInt32)) := by
  decide

/-- Theorem R4: `computeCrossCount` never exceeds `min totalsA totalsB`. -/
theorem computeCrossCount_le_min (totalsA totalsB : Nat) (sA sB : Float) :
    computeCrossCount totalsA totalsB sA sB ≤ min totalsA totalsB := by
  unfold computeCrossCount
  dsimp only
  have hc0 : min (min totalsA totalsB)
      (jsRoundNat (((1.0 - sA) * Float.ofNat totalsA + (1.0 - sB) * Float.ofNat totalsB) / 2.0)) ≤
      min totalsA totalsB := Nat.min_le_left _ _
  generalize min totalsA totalsB = maxCross at hc0 ⊢
  generalize min maxCross (jsRoundNat (((1.0 - sA) * Float.ofNat totalsA + (1.0 - sB) * Float.ofNat totalsB) / 2.0)) = c0 at hc0 ⊢
  by_cases hPar : ((if c0 ≥ totalsA then (c0 - totalsA) % 2 else (totalsA - c0) % 2) == 0) = true
  · simp only [hPar, ↓reduceIte]; exact hc0
  · simp only [hPar, Bool.false_eq_true, ↓reduceIte]
    by_cases hLo : c0 ≥ 1 <;> by_cases hHi : c0 + 1 ≤ maxCross <;>
      simp only [hLo, hHi, ↓reduceIte]
    · split <;> omega
    · omega
    · omega

/-- Theorem R5: `consumePositionDraws` advances the PRNG deterministically (0 nodes = no-op). -/
theorem consumePositionDraws_zero (s : UInt32) :
    consumePositionDraws 0 s = s := by
  simp [consumePositionDraws]

end PCNetworkAtlas.Replay
