/-
  NetworkAtlasCertifier.lean
  Proof-Carrying Network Atlas Certifier (PC-Network-Atlas) — Verified CLI

  Subcommands:
    1. network-atlas-certifier certify-scenario <scenario.json>
       Mode: in-Lean identity checking (exact `Nat`/`Int`/`UInt32` for graph,
       adjacency reciprocity, stub conservation, SI state machine, ID sets, and
       history step contiguity; finite-guarded `Float` + tolerance for `risk`,
       `exposure`, `metrics`, `meanField`, and `history` rates).

    2. network-atlas-certifier certify-experiment <experiment.json>
       Mode: in-Lean identity checking across all stochastic replicates and
       recomputed summary statistics (`meanGap`, `meanFinalA/B`,
       `gapQuantile05`, `gapQuantile95`) with explicit `NaN`/`Inf` rejection.

    3. network-atlas-certifier certify-csv <export.csv>
       Mode: in-Lean identity checking on `# key,value` header + 6-decimal
       rounded trajectory CSV (display-rounded tolerance explicitly documented).

    4. network-atlas-certifier certify-replay <scenario.json>
       Mode: differential recomputation from `(scenario.seed, scenario.parameters)`.
       Independently executes `mulberry32`, `binomialDegree`, `buildNetwork`, and
       `stepOutbreak` inside pure Lean 4 core and diffs exact `UInt32` RNG states,
       degree targets, edge set, initial/current infected IDs, per-node `infectedAt`,
       unmatched count, and group metrics against the exported JSON.

    5. network-atlas-certifier certify-experiment-replay <experiment.json>
       Mode: differential recomputation across ALL stochastic replicates from
       `(baseSeed, parameters, stepsPerReplicate)`.

  Exit codes:
    0 = CERTIFIED PASS
    1 = CERTIFIED FAIL (invariant violation or degenerate empty input)
    2 = CLI usage, input-file read, or JSON/CSV parse error
-/

import NetworkAtlasCore
import NetworkAtlasReplay
import JsonLite
import Std.Data.HashMap
import Std.Data.HashSet

open PCNetworkAtlas.Core
open PCNetworkAtlas.Replay
open PCNetworkAtlas.JsonLite

namespace PCNetworkAtlas.Certifier

private def tolRate : Float := 1.0e-9
private def tolMean : Float := 1.0e-9
private def tolCsv  : Float := 1.0e-6

private def parseGroup (label : String) (s : String) : Except String Group :=
  match s with
  | "A" => .ok .A
  | "B" => .ok .B
  | other => .error s!"invalid group for {label}: '{other}'"

private def parseProtectionRule (label : String) (s : String) : Except String ProtectionRule :=
  match s with
  | "random" => .ok .random
  | "highest-degree" => .ok .highestDegree
  | "bridge" => .ok .bridge
  | other => .error s!"invalid protectionRule for {label}: '{other}'"

private def parseProtectionDirection (label : String) (s : String) : Except String ProtectionDirection :=
  match s with
  | "in" => .ok .inDir
  | "out" => .ok .outDir
  | "both" => .ok .bothDir
  | other => .error s!"invalid protectionDirection for {label}: '{other}'"

private structure InterventionParams where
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

private def interventionEffs (ip : InterventionParams) : Float × Float :=
  match ip.protectionDirection with
  | .bothDir => (ip.protectionInEffectiveness, ip.protectionOutEffectiveness)
  | .outDir  => (0.0, ip.protectionEffectiveness)
  | .inDir   => (ip.protectionEffectiveness, 0.0)

private def parseInfectionEvents (label : String) (arr : Array Json) :
    Except String (Array InfectionEvent) := do
  let mut out : Array InfectionEvent := Array.mkEmpty arr.size
  for i in [0:arr.size] do
    let je := arr[i]!
    let lbl := s!"{label}[{i}]"
    let step ← asNat s!"{lbl}.step" (← getField lbl je "step")
    let nodeId ← asNat s!"{lbl}.nodeId" (← getField lbl je "nodeId")
    let sourceId ← asNat s!"{lbl}.sourceId" (← getField lbl je "sourceId")
    out := out.push { step, nodeId, sourceId }
  return out

private def parseInterventionParams (ver : Nat) (jp : Json) :
    Except String InterventionParams := do
  if ver == 1 then
    return {}
  else
    let budget ← asNat "parameters.protectionBudget" (← getField "parameters" jp "protectionBudget")
    let rule ← parseProtectionRule "parameters.protectionRule"
      (← asStr "parameters.protectionRule" (← getField "parameters" jp "protectionRule"))
    let dir ← parseProtectionDirection "parameters.protectionDirection"
      (← asStr "parameters.protectionDirection" (← getField "parameters" jp "protectionDirection"))
    let protEff ← if ver >= 5 then
      asFloatForGate "parameters.protectionEffectiveness" (← getField "parameters" jp "protectionEffectiveness")
    else
      pure 1.0
    let (inBudget, inRule, inEff, outBudget, outRule, outEff) ← if ver >= 7 then do
      let ib ← asNat "parameters.protectionInBudget" (← getField "parameters" jp "protectionInBudget")
      let ir ← parseProtectionRule "parameters.protectionInRule"
        (← asStr "parameters.protectionInRule" (← getField "parameters" jp "protectionInRule"))
      let ie ← asFloatForGate "parameters.protectionInEffectiveness" (← getField "parameters" jp "protectionInEffectiveness")
      let ob ← asNat "parameters.protectionOutBudget" (← getField "parameters" jp "protectionOutBudget")
      let orule ← parseProtectionRule "parameters.protectionOutRule"
        (← asStr "parameters.protectionOutRule" (← getField "parameters" jp "protectionOutRule"))
      let oe ← asFloatForGate "parameters.protectionOutEffectiveness" (← getField "parameters" jp "protectionOutEffectiveness")
      pure (ib, ir, ie, ob, orule, oe)
    else
      pure (0, .random, 1.0, 0, .random, 1.0)
    let recRate ← asFloatForGate "parameters.recoveryRate" (← getField "parameters" jp "recoveryRate")
    let edgeChurn ← if ver >= 6 then
      asFloatForGate "parameters.edgeChurn" (← getField "parameters" jp "edgeChurn")
    else
      pure 0.0
    return {
      protectionBudget := budget, protectionRule := rule, protectionDirection := dir,
      protectionEffectiveness := protEff,
      protectionInBudget := inBudget, protectionInRule := inRule, protectionInEffectiveness := inEff,
      protectionOutBudget := outBudget, protectionOutRule := outRule, protectionOutEffectiveness := outEff,
      recoveryRate := recRate, edgeChurn := edgeChurn
    }

private def groupName : Group → String
  | .A => "A"
  | .B => "B"

private def isFiniteF (x : Float) : Bool :=
  !x.isNaN && !x.isInf

private def sortNatList (xs : Array Nat) : Array Nat :=
  xs.qsort (· < ·)

private def sortFloatArray (xs : Array Float) : Array Float :=
  xs.qsort (· < ·)

private def pushIfBad (violations : Array String) (cond : Bool) (msg : String) : Array String :=
  if cond then violations else violations.push msg

private def checkFiniteAndApprox (violations : Array String) (tag label : String)
    (actual expected tol : Float) : Array String :=
  if !isFiniteF actual then
    violations.push s!"[NON_FINITE_VALUE] {label}: got non-finite value ({actual})"
  else if !isFiniteF expected then
    violations.push s!"[NON_FINITE_VALUE] {label}: expected value is non-finite ({expected})"
  else if (actual - expected).abs > tol then
    violations.push s!"{tag} {label}: exported={actual} expected={expected} diff={(actual - expected).abs} > tol={tol}"
  else
    violations

private def checkFiniteUnit (violations : Array String) (label : String) (x : Float) : Array String :=
  if !isFiniteF x then
    violations.push s!"[NON_FINITE_VALUE] {label}: got non-finite value ({x})"
  else if x < 0.0 || x > 1.0 then
    violations.push s!"[OUT_OF_RANGE] {label}: value {x} outside [0, 1]"
  else
    violations

private def checkHistoryArray (jHist : Array Json) (expectedStep : Nat)
    (expFinalCumA expFinalCumB expFinalPrevA expFinalPrevB : Float)
    (allowRecovery : Bool) (isV2 : Bool)
    (label : String) (violations0 : Array String) : Except String (Array String) := do
  let mut v := violations0
  if jHist.size != expectedStep + 1 then
    v := v.push s!"[HISTORY_LENGTH_MISMATCH] {label}: length={jHist.size}, expected={expectedStep + 1}"
  if jHist.size == 0 then
    v := v.push s!"[EMPTY_INPUT] {label}: history array is empty"
    return v
  let mut prevCumA : Float := 0.0
  let mut prevCumB : Float := 0.0
  let mut prevPrevA : Float := 0.0
  let mut prevPrevB : Float := 0.0
  let mut prevEverA : Float := 0.0
  let mut prevEverB : Float := 0.0
  let mut havePrev := false
  let mut lastCumA : Float := 0.0
  let mut lastCumB : Float := 0.0
  let mut lastPrevA : Float := 0.0
  let mut lastPrevB : Float := 0.0
  for i in [0:jHist.size] do
    let hp := jHist[i]!
    let lbl := s!"{label}[{i}]"
    let t ← asNat s!"{lbl}.t" (← getField lbl hp "t")
    let cA ← asFloatForGate s!"{lbl}.A" (← getField lbl hp "A")
    let cB ← asFloatForGate s!"{lbl}.B" (← getField lbl hp "B")
    let pA ← asFloatForGate s!"{lbl}.infectedA" (← getField lbl hp "infectedA")
    let pB ← asFloatForGate s!"{lbl}.infectedB" (← getField lbl hp "infectedB")
    let everA ← if isV2 then asFloatForGate s!"{lbl}.everA" (← getField lbl hp "everA") else pure pA
    let everB ← if isV2 then asFloatForGate s!"{lbl}.everB" (← getField lbl hp "everB") else pure pB
    let recA ← if isV2 then asFloatForGate s!"{lbl}.recoveredA" (← getField lbl hp "recoveredA") else pure 0.0
    let recB ← if isV2 then asFloatForGate s!"{lbl}.recoveredB" (← getField lbl hp "recoveredB") else pure 0.0
    if t != i then
      v := v.push s!"[HISTORY_STEP_GAP] {lbl}: t={t}, expected={i}"
    v := checkFiniteUnit v s!"{lbl}.A" cA
    v := checkFiniteUnit v s!"{lbl}.B" cB
    v := checkFiniteUnit v s!"{lbl}.infectedA" pA
    v := checkFiniteUnit v s!"{lbl}.infectedB" pB
    if isV2 then
      v := checkFiniteUnit v s!"{lbl}.everA" everA
      v := checkFiniteUnit v s!"{lbl}.everB" everB
      v := checkFiniteUnit v s!"{lbl}.recoveredA" recA
      v := checkFiniteUnit v s!"{lbl}.recoveredB" recB
      v := checkFiniteAndApprox v "[SIR_PARTITION_MISMATCH]" s!"{lbl}.everA" everA (pA + recA) tolRate
      v := checkFiniteAndApprox v "[SIR_PARTITION_MISMATCH]" s!"{lbl}.everB" everB (pB + recB) tolRate
    if i == 0 then
      if isFiniteF cA && cA.abs > tolRate then
        v := v.push s!"[HISTORY_T0_CUMULATIVE] {lbl}: A={cA} at t=0, expected 0"
      if isFiniteF cB && cB.abs > tolRate then
        v := v.push s!"[HISTORY_T0_CUMULATIVE] {lbl}: B={cB} at t=0, expected 0"
    if havePrev then
      if isFiniteF cA && isFiniteF prevCumA && cA + tolRate < prevCumA then
        v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: A dropped from {prevCumA} to {cA}"
      if isFiniteF cB && isFiniteF prevCumB && cB + tolRate < prevCumB then
        v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: B dropped from {prevCumB} to {cB}"
      if isFiniteF everA && isFiniteF prevEverA && everA + tolRate < prevEverA then
        v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: everA dropped from {prevEverA} to {everA}"
      if isFiniteF everB && isFiniteF prevEverB && everB + tolRate < prevEverB then
        v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: everB dropped from {prevEverB} to {everB}"
      if !allowRecovery then
        if isFiniteF pA && isFiniteF prevPrevA && pA + tolRate < prevPrevA then
          v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: infectedA dropped from {prevPrevA} to {pA}"
        if isFiniteF pB && isFiniteF prevPrevB && pB + tolRate < prevPrevB then
          v := v.push s!"[HISTORY_NON_MONOTONE] {lbl}: infectedB dropped from {prevPrevB} to {pB}"
    if isFiniteF cA && isFiniteF everA && cA > everA + tolRate then
      v := v.push s!"[PREV_LT_CUMRATE] {lbl}: A cumulativeRate={cA} > everRate={everA}"
    if isFiniteF cB && isFiniteF everB && cB > everB + tolRate then
      v := v.push s!"[PREV_LT_CUMRATE] {lbl}: B cumulativeRate={cB} > everRate={everB}"
    prevCumA := cA; prevCumB := cB; prevPrevA := pA; prevPrevB := pB
    prevEverA := everA; prevEverB := everB
    lastCumA := cA; lastCumB := cB; lastPrevA := pA; lastPrevB := pB
    havePrev := true
  v := checkFiniteAndApprox v "[HISTORY_ENDPOINT_MISMATCH]" s!"{label}[last].A" lastCumA expFinalCumA tolRate
  v := checkFiniteAndApprox v "[HISTORY_ENDPOINT_MISMATCH]" s!"{label}[last].B" lastCumB expFinalCumB tolRate
  v := checkFiniteAndApprox v "[HISTORY_ENDPOINT_MISMATCH]" s!"{label}[last].infectedA" lastPrevA expFinalPrevA tolRate
  v := checkFiniteAndApprox v "[HISTORY_ENDPOINT_MISMATCH]" s!"{label}[last].infectedB" lastPrevB expFinalPrevB tolRate
  return v

/-! ## Subcommand 1: `certify-scenario <scenario.json>` -/

private def certifyScenario (path : String) : IO (UInt32 × String) := do
  let content ← IO.FS.readFile path
  let doc ← match JsonLite.parse content with
    | .ok j => pure j
    | .error e => throw <| IO.userError s!"JSON parse error in '{path}': {e}"

  let check : Except String (Array String × String) := do
    let mut v : Array String := #[]
    let fmt ← asStr "format" (← getField "root" doc "format")
    if fmt != "network-atlas-scenario" then
      v := v.push s!"[FORMAT_MISMATCH] format='{fmt}', expected='network-atlas-scenario'"
    let ver ← asNat "version" (← getField "root" doc "version")
    if ver != 1 && ver != 2 && ver != 3 && ver != 4 && ver != 5 && ver != 6 && ver != 7 then
      v := v.push s!"[VERSION_MISMATCH] version={ver}, expected=1, 2, 3, 4, 5, 6, or 7"
    let isV2 := ver >= 2
    let isV3 := ver >= 3
    let isV7 := ver >= 7

    let scen ← getField "root" doc "scenario"
    let seed ← asInt "scenario.seed" (← getField "scenario" scen "seed")
    let params ← getField "scenario" scen "parameters"
    let nA ← asNat "parameters.nA" (← getField "parameters" params "nA")
    let nB ← asNat "parameters.nB" (← getField "parameters" params "nB")
    let kA ← asNat "parameters.kA" (← getField "parameters" params "kA")
    let kB ← asNat "parameters.kB" (← getField "parameters" params "kB")
    let sA ← asFloatForGate "parameters.sA" (← getField "parameters" params "sA")
    let sB ← asFloatForGate "parameters.sB" (← getField "parameters" params "sB")
    let cA ← asFloatForGate "parameters.cA" (← getField "parameters" params "cA")
    let cB ← asFloatForGate "parameters.cB" (← getField "parameters" params "cB")
    let pA ← asFloatForGate "parameters.pA" (← getField "parameters" params "pA")
    let pB ← asFloatForGate "parameters.pB" (← getField "parameters" params "pB")
    let ip ← parseInterventionParams ver params
    let protBudget := ip.protectionBudget
    let protDir := ip.protectionDirection
    let protEff := ip.protectionEffectiveness
    let (effIn, effOut) := interventionEffs ip
    let recRate := ip.recoveryRate
    let edgeChurn := ip.edgeChurn
    if ver >= 4 then
      let prng ← asStr "scenario.prng" (← getField "scenario" scen "prng")
      let expPrng := if ver >= 6 && edgeChurn > 0.0 then "counter-fmix32-step-v1" else "counter-fmix32-age-v1"
      if prng != expPrng then
        v := v.push s!"[PRNG_MISMATCH] scenario.prng='{prng}', expected='{expPrng}'"
    v := checkFiniteUnit v "parameters.sA" sA
    v := checkFiniteUnit v "parameters.sB" sB
    v := checkFiniteUnit v "parameters.cA" cA
    v := checkFiniteUnit v "parameters.cB" cB
    v := checkFiniteUnit v "parameters.pA" pA
    v := checkFiniteUnit v "parameters.pB" pB
    if ver >= 5 then
      v := checkFiniteUnit v "parameters.protectionEffectiveness" protEff
    if isV7 then
      v := checkFiniteUnit v "parameters.protectionInEffectiveness" ip.protectionInEffectiveness
      v := checkFiniteUnit v "parameters.protectionOutEffectiveness" ip.protectionOutEffectiveness
    if ver >= 6 then
      v := checkFiniteUnit v "parameters.edgeChurn" edgeChurn
    if isV2 then
      v := checkFiniteUnit v "parameters.recoveryRate" recRate

    let initCond ← getField "root" doc "initialConditions"
    let initRand ← asInt "initialConditions.randomState" (← getField "initialConditions" initCond "randomState")
    let expInitRand := initialRandomStateU32 seed
    if normalizeUInt32 initRand != expInitRand then
      v := v.push s!"[INITIAL_RANDOM_STATE_MISMATCH] got={normalizeUInt32 initRand} (raw={initRand}), expected={expInitRand}"
    let initIdsJson ← asArr "initialConditions.infectedIds" (← getField "initialConditions" initCond "infectedIds")
    let mut initIdsExported : Array Nat := #[]
    for jid in initIdsJson do
      initIdsExported := initIdsExported.push (← asNat "initialConditions.infectedIds[]" jid)
    let initPrev ← getField "initialConditions" initCond "prevalence"
    let initPrevA ← asFloatForGate "initialConditions.prevalence.A" (← getField "initialConditions.prevalence" initPrev "A")
    let initPrevB ← asFloatForGate "initialConditions.prevalence.B" (← getField "initialConditions.prevalence" initPrev "B")

    let curr ← getField "root" doc "current"
    let step ← asNat "current.step" (← getField "current" curr "step")
    if ver <= 3 then
      let _currRand ← asInt "current.randomState" (← getField "current" curr "randomState")
    let unmatched ← asNat "current.unmatchedPairings" (← getField "current" curr "unmatchedPairings")
    let currIdsJson ← asArr "current.infectedIds" (← getField "current" curr "infectedIds")
    let mut currIdsExported : Array Nat := #[]
    for jid in currIdsJson do
      currIdsExported := currIdsExported.push (← asNat "current.infectedIds[]" jid)

    let net ← getField "root" doc "network"
    let nodesJson ← asArr "network.nodes" (← getField "network" net "nodes")
    let edgesJson ← asArr "network.edges" (← getField "network" net "edges")

    if nodesJson.size == 0 || (nA == 0 && nB == 0) then
      v := v.push s!"[EMPTY_INPUT] scenario has zero nodes (nodes={nodesJson.size}, nA={nA}, nB={nB})"
      return (v, "EMPTY")
    if nodesJson.size != nA + nB then
      v := v.push s!"[NODE_COUNT_MISMATCH] nodes.length={nodesJson.size}, nA+nB={nA + nB}"

    -- Parse nodes and verify per-node invariants
    let mut nodeMap : Std.HashMap Nat NodeState := {}
    let mut nodesList : Array NodeState := #[]
    let mut seenIds : Std.HashSet Nat := {}
    let mut initIdsActual : Array Nat := #[]
    let mut currIdsActual : Array Nat := #[]
    let mut adjPairs : Std.HashSet (Nat × Nat) := {}
    for i in [0:nodesJson.size] do
      let jn := nodesJson[i]!
      let lbl := s!"nodes[{i}]"
      let id ← asNat s!"{lbl}.id" (← getField lbl jn "id")
      let grp ← parseGroup s!"{lbl}.group" (← asStr s!"{lbl}.group" (← getField lbl jn "group"))
      let degTarget ← asNat s!"{lbl}.degreeTarget" (← getField lbl jn "degreeTarget")
      let deg ← asNat s!"{lbl}.degree" (← getField lbl jn "degree")
      let nbJson ← asArr s!"{lbl}.neighborIds" (← getField lbl jn "neighborIds")
      let mut nbs : Array Nat := #[]
      for jnb in nbJson do
        nbs := nbs.push (← asNat s!"{lbl}.neighborIds[]" jnb)
      let infected ← asBool s!"{lbl}.infected" (← getField lbl jn "infected")
      let initial ← asBool s!"{lbl}.initial" (← getField lbl jn "initial")
      let infectedAt ← asOptNat s!"{lbl}.infectedAt" (← getField lbl jn "infectedAt")
      let recovered ← if isV2 then asBool s!"{lbl}.recovered" (← getField lbl jn "recovered") else pure false
      let everInfected ← if isV2 then asBool s!"{lbl}.everInfected" (← getField lbl jn "everInfected") else pure infected
      let recoveredAt ← if isV2 then asOptNat s!"{lbl}.recoveredAt" (← getField lbl jn "recoveredAt") else pure none
      let isProtected ← if isV2 then asBool s!"{lbl}.protected" (← getField lbl jn "protected") else pure false
      let isProtectedIn ← if isV7 then
        asBool s!"{lbl}.protectedIn" (← getField lbl jn "protectedIn")
      else
        pure (isV2 && protDir == .inDir && isProtected)
      let isProtectedOut ← if isV7 then
        asBool s!"{lbl}.protectedOut" (← getField lbl jn "protectedOut")
      else
        pure (isV2 && protDir == .outDir && isProtected)
      let infNb ← asNat s!"{lbl}.infectiousNeighbors" (← getField lbl jn "infectiousNeighbors")
      let exposure ← asFloatForGate s!"{lbl}.exposure" (← getField lbl jn "exposure")
      let risk ← asFloatForGate s!"{lbl}.risk" (← getField lbl jn "risk")

      if seenIds.contains id then
        v := v.push s!"[DUPLICATE_NODE_ID] id={id}"
      else
        seenIds := seenIds.insert id
      if id >= nA + nB then
        v := v.push s!"[INVALID_NODE_ID] id={id} >= nA+nB={nA + nB}"
      if deg != nbs.size then
        v := v.push s!"[DEGREE_MISMATCH] node {id}: degree={deg}, neighborIds.length={nbs.size}"
      if deg > degTarget then
        v := v.push s!"[DEGREE_OVER_TARGET] node {id}: degree={deg} > degreeTarget={degTarget}"
      let kMax := 4 * (match grp with | .A => kA | .B => kB)
      if degTarget > kMax then
        v := v.push s!"[TARGET_OVER_4K] node {id}: degreeTarget={degTarget} > 4*k={kMax}"

      let ns : NodeState := {
        id, group := grp, degreeTarget := degTarget, degree := deg,
        neighborIds := nbs.toList, infected, initial, infectedAt,
        infectiousNeighbors := infNb, exposure, risk,
        recovered, everInfected, recoveredAt, isProtected,
        isProtectedIn, isProtectedOut
      }
      if isV2 then
        if !nodeSIRConsistent step ns then
          v := v.push s!"[NODE_SIR_INVARIANT] node {id}: initial={initial}, infected={infected}, recovered={recovered}, ever={everInfected}, infAt={repr infectedAt}, recAt={repr recoveredAt}, step={step}"
        if initial && isProtectedIn then
          v := v.push s!"[PROTECTION_ELIGIBILITY_MISMATCH] node {id}: In-protected node is initially infected"
        if isV7 && isProtected != (isProtectedIn || isProtectedOut) then
          v := v.push s!"[PROTECTION_ELIGIBILITY_MISMATCH] node {id}: protected={isProtected} != (protectedIn={isProtectedIn} || protectedOut={isProtectedOut})"
      else
        if !nodeSIConsistent step ns then
          v := v.push s!"[NODE_SI_INVARIANT] node {id}: initial={initial}, infected={infected}, infectedAt={repr infectedAt}, step={step}"
      if initial then initIdsActual := initIdsActual.push id
      if infected then currIdsActual := currIdsActual.push id

      let mut nbSeen : Std.HashSet Nat := {}
      for nb in nbs do
        if nb == id then
          v := v.push s!"[SELF_LOOP] node {id} lists itself as neighbor"
        if nbSeen.contains nb then
          v := v.push s!"[DUPLICATE_EDGE] node {id} lists neighbor {nb} twice"
        else
          nbSeen := nbSeen.insert nb
        adjPairs := adjPairs.insert (id, nb)

      nodeMap := nodeMap.insert id ns
      nodesList := nodesList.push ns

    -- Verify ID sets match exported initialConditions / current
    if sortNatList initIdsExported != sortNatList initIdsActual then
      v := v.push s!"[INITIAL_IDS_MISMATCH] exported={initIdsExported.size} actual={initIdsActual.size}"
    if sortNatList currIdsExported != sortNatList currIdsActual then
      v := v.push s!"[CURRENT_INFECTED_IDS_MISMATCH] exported={currIdsExported.size} actual={currIdsActual.size}"

    -- Verify adjacency reciprocity
    let mut asymCount : Nat := 0
    for (u, w) in adjPairs.toList do
      if !adjPairs.contains (w, u) then
        asymCount := asymCount + 1
        if asymCount ≤ 5 then
          v := v.push s!"[ASYMMETRIC_ADJACENCY] ({u} -> {w}) lacks reverse edge ({w} -> {u})"
    if asymCount > 5 then
      v := v.push s!"[ASYMMETRIC_ADJACENCY] ... {asymCount} total asymmetric neighbor links"

    -- Parse edges and verify simple graph + match with adjacency lists
    let mut edgeSet : Std.HashSet (Nat × Nat) := {}
    let mut crossEdges : Nat := 0
    let mut withinEdges : Nat := 0
    let mut discordantEdges : Nat := 0
    for i in [0:edgesJson.size] do
      let je ← asArr s!"edges[{i}]" edgesJson[i]!
      if je.size != 2 then
        throw s!"edges[{i}] must be a 2-element array"
      let a ← asNat s!"edges[{i}][0]" je[0]!
      let b ← asNat s!"edges[{i}][1]" je[1]!
      if a == b then
        v := v.push s!"[SELF_LOOP] edge {i}: ({a}, {b})"
      let key := edgeCanonical a b
      if edgeSet.contains key then
        v := v.push s!"[DUPLICATE_EDGE] edge {i}: ({a}, {b})"
      else
        edgeSet := edgeSet.insert key
      match nodeMap[a]?, nodeMap[b]? with
      | some na, some nb =>
        if !adjPairs.contains (a, b) || !adjPairs.contains (b, a) then
          v := v.push s!"[ASYMMETRIC_ADJACENCY] edge ({a}, {b}) missing from neighborIds"
        if edgeIsCross na.group nb.group then
          crossEdges := crossEdges + 1
        else
          withinEdges := withinEdges + 1
        if isV2 then
          if edgeIsDiscordantV7 (effIn >= 1.0) (effOut >= 1.0)
               na.infected na.everInfected na.isProtectedIn na.isProtectedOut
               nb.infected nb.everInfected nb.isProtectedIn nb.isProtectedOut then
            discordantEdges := discordantEdges + 1
        else
          if edgeIsDiscordant na.infected nb.infected then
            discordantEdges := discordantEdges + 1
      | _, _ =>
        v := v.push s!"[INVALID_EDGE_ENDPOINT] edge {i}: ({a}, {b}) references unknown node"

    if adjPairs.size != 2 * edgeSet.size then
      v := v.push s!"[EDGE_LIST_ADJ_MISMATCH] directed neighbor entries={adjPairs.size}, 2*|E|={2 * edgeSet.size}"

    -- Verify per-node infectiousNeighbors, exposure, risk & aggregate group metrics
    let mut nodesA : List NodeState := []
    let mut nodesB : List NodeState := []
    let mut sameStubsA : Nat := 0; let mut crossStubsA : Nat := 0
    let mut sameStubsB : Nat := 0; let mut crossStubsB : Nat := 0
    let mut susRiskSumA : Float := 0.0; let mut susExpSumA : Float := 0.0
    let mut susRiskSumB : Float := 0.0; let mut susExpSumB : Float := 0.0
    let mut badNodeMetricCount : Nat := 0
    let mut protInActual : Nat := 0
    let mut protOutActual : Nat := 0
    let fullBlockIn := effIn >= 1.0
    let fullBlockOut := effOut >= 1.0
    for ns in nodesList do
      if ns.isProtectedIn then protInActual := protInActual + 1
      if ns.isProtectedOut then protOutActual := protOutActual + 1
      let mut unprotInf : Nat := 0
      let mut protInf : Nat := 0
      let mut sameC : Nat := 0
      let mut crossC : Nat := 0
      for nbId in ns.neighborIds do
        match nodeMap[nbId]? with
        | some nb =>
          if nb.infected then
            if isV2 && nb.isProtectedOut then
              if !fullBlockOut then protInf := protInf + 1
            else
              unprotInf := unprotInf + 1
          if nb.group == ns.group then sameC := sameC + 1 else crossC := crossC + 1
        | none => pure ()
      let infCount := unprotInf + protInf
      if ns.infectiousNeighbors != infCount then
        badNodeMetricCount := badNodeMetricCount + 1
        if badNodeMetricCount ≤ 5 then
          v := v.push s!"[INFECTIOUS_NEIGHBORS_MISMATCH] node {ns.id}: exported={ns.infectiousNeighbors}, actual={infCount}"
      let expExp : Float := if ns.degree > 0 then Float.ofNat infCount / Float.ofNat ns.degree else 0.0
      let pG := match ns.group with | .A => pA | .B => pB
      let expRisk : Float :=
        if isFiniteF pG && isFiniteF effIn && isFiniteF effOut then
          if isV2 then expectedNodeRiskV7 fullBlockIn effIn effOut ns.infected ns.recovered ns.isProtectedIn pG unprotInf protInf
          else expectedNodeRisk ns.infected pG infCount
        else 0.0
      if !isFiniteF ns.exposure then
        v := v.push s!"[NON_FINITE_VALUE] node {ns.id}.exposure: {ns.exposure}"
      else if (ns.exposure - expExp).abs > tolRate then
        badNodeMetricCount := badNodeMetricCount + 1
        if badNodeMetricCount ≤ 5 then
          v := v.push s!"[EXPOSURE_MISMATCH] node {ns.id}: exported={ns.exposure}, expected={expExp}"
      if !isFiniteF ns.risk then
        v := v.push s!"[NON_FINITE_VALUE] node {ns.id}.risk: {ns.risk}"
      else if isFiniteF pG && isFiniteF effIn && isFiniteF effOut && (ns.risk - expRisk).abs > tolRate then
        badNodeMetricCount := badNodeMetricCount + 1
        if badNodeMetricCount ≤ 5 then
          v := v.push s!"[RISK_MISMATCH] node {ns.id}: exported={ns.risk}, expected={expRisk}"
      match ns.group with
      | .A =>
        nodesA := ns :: nodesA
        sameStubsA := sameStubsA + sameC
        crossStubsA := crossStubsA + crossC
        if !ns.infected && !ns.recovered then
          susRiskSumA := susRiskSumA + expRisk
          susExpSumA := susExpSumA + expExp
      | .B =>
        nodesB := ns :: nodesB
        sameStubsB := sameStubsB + sameC
        crossStubsB := crossStubsB + crossC
        if !ns.infected && !ns.recovered then
          susRiskSumB := susRiskSumB + expRisk
          susExpSumB := susExpSumB + expExp

    let cntA := if isV2 then aggregateGroupV2 nodesA else aggregateGroup nodesA
    let cntB := if isV2 then aggregateGroupV2 nodesB else aggregateGroup nodesB
    if isV2 then
      if protDir == .bothDir then
        let expIn := min ip.protectionInBudget (cntA.eligible + cntB.eligible)
        let expOut := min ip.protectionOutBudget (cntA.n + cntB.n)
        if protInActual != expIn then
          v := v.push s!"[PROTECTION_BUDGET_MISMATCH] protectedIn={protInActual}, expected={expIn}"
        if protOutActual != expOut then
          v := v.push s!"[PROTECTION_BUDGET_MISMATCH] protectedOut={protOutActual}, expected={expOut}"
      else
        let eligProt := if protDir == .inDir then cntA.eligible + cntB.eligible else cntA.n + cntB.n
        let expProtTotal := min protBudget eligProt
        if cntA.protectedCount + cntB.protectedCount != expProtTotal then
          v := v.push s!"[PROTECTION_BUDGET_MISMATCH] protected={cntA.protectedCount + cntB.protectedCount}, expected={expProtTotal}"
    if cntA.n != nA then
      v := v.push s!"[GROUP_METRIC_MISMATCH] A.n={cntA.n}, expected={nA}"
    if cntB.n != nB then
      v := v.push s!"[GROUP_METRIC_MISMATCH] B.n={cntB.n}, expected={nB}"
    if crossStubsA != crossStubsB then
      v := v.push s!"[CROSS_STUB_RECIPROCITY] crossStubsA={crossStubsA} != crossStubsB={crossStubsB}"
    if crossStubsA != crossEdges then
      v := v.push s!"[EDGE_PARTITION_MISMATCH] crossStubsA={crossStubsA} != crossEdges={crossEdges}"

    -- Exact stub-conservation law: sum(degreeTarget) == 2 * |E| + unmatched
    let sumTarget := cntA.targetDegreeSum + cntB.targetDegreeSum
    if sumTarget != 2 * edgeSet.size + unmatched then
      v := v.push s!"[STUB_CONSERVATION_MISMATCH] sumTarget={sumTarget}, 2*|E|+unmatched={2 * edgeSet.size + unmatched} (|E|={edgeSet.size}, unmatched={unmatched})"

    -- Verify exported `current.metrics`
    let m ← getField "current" curr "metrics"
    let mStep ← asNat "metrics.step" (← getField "metrics" m "step")
    if mStep != step then
      v := v.push s!"[GROUP_METRIC_MISMATCH] metrics.step={mStep} != current.step={step}"
    let mCross ← asNat "metrics.crossEdges" (← getField "metrics" m "crossEdges")
    let mWithin ← asNat "metrics.withinEdges" (← getField "metrics" m "withinEdges")
    let mDisc ← asNat "metrics.discordantEdges" (← getField "metrics" m "discordantEdges")
    let mEligA ← asNat "metrics.eligibleA" (← getField "metrics" m "eligibleA")
    let mEligB ← asNat "metrics.eligibleB" (← getField "metrics" m "eligibleB")
    let mGap ← asFloatForGate "metrics.gap" (← getField "metrics" m "gap")
    if mCross != crossEdges then v := v.push s!"[EDGE_PARTITION_MISMATCH] metrics.crossEdges={mCross}, actual={crossEdges}"
    if mWithin != withinEdges then v := v.push s!"[EDGE_PARTITION_MISMATCH] metrics.withinEdges={mWithin}, actual={withinEdges}"
    if mDisc != discordantEdges then v := v.push s!"[EDGE_PARTITION_MISMATCH] metrics.discordantEdges={mDisc}, actual={discordantEdges}"
    if mEligA != cntA.eligible then v := v.push s!"[GROUP_METRIC_MISMATCH] metrics.eligibleA={mEligA}, actual={cntA.eligible}"
    if mEligB != cntB.eligible then v := v.push s!"[GROUP_METRIC_MISMATCH] metrics.eligibleB={mEligB}, actual={cntB.eligible}"

    let checkGroup (g : Group) (cnt : GroupCounts) (sameS crossS : Nat)
        (susRiskSum susExpSum : Float) (v0 : Array String) : Except String (Array String × Float × Float) := do
      let mut vg := v0
      let gName := groupName g
      let mg ← getField "metrics" m gName
      let gn ← asNat s!"metrics.{gName}.n" (← getField s!"metrics.{gName}" mg "n")
      let gInf ← asNat s!"metrics.{gName}.infected" (← getField s!"metrics.{gName}" mg "infected")
      let gCum ← asNat s!"metrics.{gName}.cumulative" (← getField s!"metrics.{gName}" mg "cumulative")
      let gIso ← asNat s!"metrics.{gName}.isolated" (← getField s!"metrics.{gName}" mg "isolated")
      let gPrev ← asFloatForGate s!"metrics.{gName}.prevalence" (← getField s!"metrics.{gName}" mg "prevalence")
      let gCumR ← asFloatForGate s!"metrics.{gName}.cumulativeRate" (← getField s!"metrics.{gName}" mg "cumulativeRate")
      let gNextR ← asFloatForGate s!"metrics.{gName}.nextRisk" (← getField s!"metrics.{gName}" mg "nextRisk")
      let gExp ← asFloatForGate s!"metrics.{gName}.exposure" (← getField s!"metrics.{gName}" mg "exposure")
      let gAvgD ← asFloatForGate s!"metrics.{gName}.avgDegree" (← getField s!"metrics.{gName}" mg "avgDegree")
      let gAvgT ← asFloatForGate s!"metrics.{gName}.avgTargetDegree" (← getField s!"metrics.{gName}" mg "avgTargetDegree")
      let gMix ← asFloatForGate s!"metrics.{gName}.mixing" (← getField s!"metrics.{gName}" mg "mixing")
      if gn != cnt.n then vg := vg.push s!"[GROUP_METRIC_MISMATCH] {gName}.n={gn}, actual={cnt.n}"
      if gInf != cnt.infected then vg := vg.push s!"[GROUP_METRIC_MISMATCH] {gName}.infected={gInf}, actual={cnt.infected}"
      if gCum != cnt.cumulative then vg := vg.push s!"[GROUP_METRIC_MISMATCH] {gName}.cumulative={gCum}, actual={cnt.cumulative}"
      if gIso != cnt.isolated then vg := vg.push s!"[GROUP_METRIC_MISMATCH] {gName}.isolated={gIso}, actual={cnt.isolated}"
      let expPrev := if cnt.n > 0 then Float.ofNat cnt.infected / Float.ofNat cnt.n else 0.0
      let expCumR := if cnt.eligible > 0 then Float.ofNat cnt.cumulative / Float.ofNat cnt.eligible else 0.0
      let expNextR := if cnt.susceptible > 0 then susRiskSum / Float.ofNat cnt.susceptible else 0.0
      let expExp := if cnt.susceptible > 0 then susExpSum / Float.ofNat cnt.susceptible else 0.0
      let expAvgD := if cnt.n > 0 then Float.ofNat cnt.degreeSum / Float.ofNat cnt.n else 0.0
      let expAvgT := if cnt.n > 0 then Float.ofNat cnt.targetDegreeSum / Float.ofNat cnt.n else 0.0
      let totS := sameS + crossS
      let expMix := if totS > 0 then Float.ofNat sameS / Float.ofNat totS else 0.0
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.prevalence" gPrev expPrev tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.cumulativeRate" gCumR expCumR tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.nextRisk" gNextR expNextR tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.exposure" gExp expExp tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.avgDegree" gAvgD expAvgD tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.avgTargetDegree" gAvgT expAvgT tolRate
      vg := checkFiniteAndApprox vg "[GROUP_METRIC_MISMATCH]" s!"metrics.{gName}.mixing" gMix expMix tolRate
      return (vg, expPrev, expCumR)

    let (vA, prevA, cumRateA) ← checkGroup .A cntA sameStubsA crossStubsA susRiskSumA susExpSumA v
    let (vB, prevB, cumRateB) ← checkGroup .B cntB sameStubsB crossStubsB susRiskSumB susExpSumB vA
    let expInitPrevA := if cntA.n > 0 then Float.ofNat cntA.initial / Float.ofNat cntA.n else 0.0
    let expInitPrevB := if cntB.n > 0 then Float.ofNat cntB.initial / Float.ofNat cntB.n else 0.0
    let vInitA := checkFiniteAndApprox vB "[INITIAL_PREVALENCE_MISMATCH]" "initialConditions.prevalence.A" initPrevA expInitPrevA tolRate
    let vInitB := checkFiniteAndApprox vInitA "[INITIAL_PREVALENCE_MISMATCH]" "initialConditions.prevalence.B" initPrevB expInitPrevB tolRate
    v := checkFiniteAndApprox vInitB "[GROUP_METRIC_MISMATCH]" "metrics.gap" mGap (cumRateA - cumRateB) tolRate

    -- Verify meanField
    let mf ← getField "current" curr "meanField"
    let mfEA ← asFloatForGate "meanField.eA" (← getField "meanField" mf "eA")
    let mfEB ← asFloatForGate "meanField.eB" (← getField "meanField" mf "eB")
    let mfRA ← asFloatForGate "meanField.riskA" (← getField "meanField" mf "riskA")
    let mfRB ← asFloatForGate "meanField.riskB" (← getField "meanField" mf "riskB")
    let expMfEA := meanFieldExposure sA cA cB
    let expMfEB := meanFieldExposure sB cB cA
    let expMfRA := meanFieldRisk pA expMfEA kA
    let expMfRB := meanFieldRisk pB expMfEB kB
    v := checkFiniteAndApprox v "[MEAN_FIELD_MISMATCH]" "meanField.eA" mfEA expMfEA tolRate
    v := checkFiniteAndApprox v "[MEAN_FIELD_MISMATCH]" "meanField.eB" mfEB expMfEB tolRate
    v := checkFiniteAndApprox v "[MEAN_FIELD_MISMATCH]" "meanField.riskA" mfRA expMfRA tolRate
    v := checkFiniteAndApprox v "[MEAN_FIELD_MISMATCH]" "meanField.riskB" mfRB expMfRB tolRate

    -- Verify history trajectory
    let histArr ← asArr "history" (← getField "root" doc "history")
    v ← checkHistoryArray histArr step cumRateA cumRateB prevA prevB (recRate > 0.0) isV2 "history" v

    -- Verify v3 transmission tree (`current.infectionEvents`)
    if isV3 then
      let evJson ← asArr "current.infectionEvents" (← getField "current" curr "infectionEvents")
      let events ← parseInfectionEvents "current.infectionEvents" evJson
      if events.size != cntA.cumulative + cntB.cumulative then
        v := v.push s!"[INFECTION_EVENT_COUNT_MISMATCH] events={events.size}, cumulative={cntA.cumulative + cntB.cumulative}"
      let mut seenEvNodes : Std.HashSet Nat := {}
      let mut prevEvStep : Nat := 0
      for i in [0:events.size] do
        let ev := events[i]!
        if ev.step == 0 || ev.step > step then
          v := v.push s!"[INFECTION_EVENT_INVALID] events[{i}]: step={ev.step} outside 1..{step}"
        if ev.step < prevEvStep then
          v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: step={ev.step} < previous={prevEvStep}"
        prevEvStep := ev.step
        if ev.nodeId == ev.sourceId then
          v := v.push s!"[INFECTION_EVENT_INVALID] events[{i}]: self-transmission nodeId={ev.nodeId}"
        if seenEvNodes.contains ev.nodeId then
          v := v.push s!"[INFECTION_EVENT_DUPLICATE_NODE] events[{i}]: duplicate nodeId={ev.nodeId}"
        else
          seenEvNodes := seenEvNodes.insert ev.nodeId
        if edgeChurn <= 0.0 && !adjPairs.contains (ev.nodeId, ev.sourceId) then
          v := v.push s!"[INFECTION_EVENT_NOT_EDGE] events[{i}]: ({ev.sourceId} -> {ev.nodeId}) not an edge"
        match nodeMap[ev.nodeId]?, nodeMap[ev.sourceId]? with
        | some dst, some src =>
          if dst.initial || dst.infectedAt != some ev.step then
            v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: dst {ev.nodeId} initial={dst.initial}, infectedAt={repr dst.infectedAt}, event.step={ev.step}"
          if fullBlockIn && dst.isProtectedIn then
            v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: In-protected dst {ev.nodeId} acquired infection"
          if fullBlockOut && src.isProtectedOut then
            v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: Out-protected src {ev.sourceId} transmitted"
          match src.infectedAt with
          | some tSrc =>
            if tSrc >= ev.step then
              v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: src {ev.sourceId} infectedAt={tSrc} >= event.step={ev.step}"
          | none =>
            v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: src {ev.sourceId} was never infected"
          match src.recoveredAt with
          | some tRec =>
            if tRec < ev.step then
              v := v.push s!"[INFECTION_EVENT_TEMPORAL_VIOLATION] events[{i}]: src {ev.sourceId} recoveredAt={tRec} < event.step={ev.step}"
          | none => pure ()
        | _, _ =>
          v := v.push s!"[INFECTION_EVENT_INVALID] events[{i}]: unknown nodeId={ev.nodeId} or sourceId={ev.sourceId}"

    let summary :=
      s!"seed={seed} step={step} N={cntA.n + cntB.n} (A={cntA.n}, B={cntB.n}) " ++
      s!"|E|={edgeSet.size} (within={withinEdges}, cross={crossEdges}, discordant={discordantEdges}) " ++
      s!"unmatched={unmatched} infA={cntA.infected} (cum={cntA.cumulative}) infB={cntB.infected} (cum={cntB.cumulative})"
    return (v, summary)

  match check with
  | .error e => throw <| IO.userError s!"schema/parse error in '{path}': {e}"
  | .ok (violations, summary) =>
    if violations.isEmpty then
      return (0, s!"CERTIFIED: PASS [certify-scenario]\n  {summary}")
    else
      let lines := violations.toList.map (fun s => s!"  - {s}")
      return (1, s!"CERTIFIED: FAIL [certify-scenario] ({violations.size} violations)\n" ++
        String.intercalate "\n" lines)

/-! ## Subcommand 2: `certify-experiment <experiment.json>` -/

private def certifyExperiment (path : String) : IO (UInt32 × String) := do
  let content ← IO.FS.readFile path
  let doc ← match JsonLite.parse content with
    | .ok j => pure j
    | .error e => throw <| IO.userError s!"JSON parse error in '{path}': {e}"

  let check : Except String (Array String × String) := do
    let mut v : Array String := #[]
    let fmt ← asStr "format" (← getField "root" doc "format")
    if fmt != "network-atlas-repeated-experiment" then
      v := v.push s!"[FORMAT_MISMATCH] format='{fmt}', expected='network-atlas-repeated-experiment'"
    let ver ← asNat "version" (← getField "root" doc "version")
    if ver != 1 && ver != 2 && ver != 3 && ver != 4 && ver != 5 && ver != 6 && ver != 7 then
      v := v.push s!"[VERSION_MISMATCH] version={ver}, expected=1, 2, 3, 4, 5, 6, or 7"
    let isV2 := ver >= 2
    let isV3 := ver >= 3

    let scen ← getField "root" doc "scenario"
    let baseSeed ← asNat "scenario.baseSeed" (← getField "scenario" scen "baseSeed")
    let params ← getField "scenario" scen "parameters"
    let nA ← asNat "parameters.nA" (← getField "parameters" params "nA")
    let nB ← asNat "parameters.nB" (← getField "parameters" params "nB")
    let cA ← asFloatForGate "parameters.cA" (← getField "parameters" params "cA")
    let cB ← asFloatForGate "parameters.cB" (← getField "parameters" params "cB")
    let ip ← parseInterventionParams ver params
    let protEff := ip.protectionEffectiveness
    let recRate := ip.recoveryRate
    let edgeChurn := ip.edgeChurn
    if ver >= 4 then
      let prng ← asStr "scenario.prng" (← getField "scenario" scen "prng")
      let expPrng := if ver >= 6 && edgeChurn > 0.0 then "counter-fmix32-step-v1" else "counter-fmix32-age-v1"
      if prng != expPrng then
        v := v.push s!"[PRNG_MISMATCH] scenario.prng='{prng}', expected='{expPrng}'"
    v := checkFiniteUnit v "parameters.cA" cA
    v := checkFiniteUnit v "parameters.cB" cB
    if ver >= 5 then
      v := checkFiniteUnit v "parameters.protectionEffectiveness" protEff
    if ver >= 7 then
      v := checkFiniteUnit v "parameters.protectionInEffectiveness" ip.protectionInEffectiveness
      v := checkFiniteUnit v "parameters.protectionOutEffectiveness" ip.protectionOutEffectiveness
    if ver >= 6 then
      v := checkFiniteUnit v "parameters.edgeChurn" edgeChurn
    if isV2 then
      v := checkFiniteUnit v "parameters.recoveryRate" recRate

    let design ← getField "root" doc "design"
    let repCount ← asNat "design.replicates" (← getField "design" design "replicates")
    let stepsPerRep ← asNat "design.stepsPerReplicate" (← getField "design" design "stepsPerReplicate")

    let reps ← asArr "replicates" (← getField "root" doc "replicates")
    if reps.size == 0 || repCount == 0 || stepsPerRep == 0 then
      v := v.push s!"[EMPTY_INPUT] degenerate experiment (replicates={reps.size}, design.replicates={repCount}, steps={stepsPerRep})"
      return (v, "EMPTY")
    if reps.size != repCount then
      v := v.push s!"[REPLICATE_COUNT_MISMATCH] replicates.length={reps.size}, design.replicates={repCount}"

    let mut gaps : Array Float := #[]
    let mut finalA : Array Float := #[]
    let mut finalB : Array Float := #[]
    let mut nonzeroUnm : Nat := 0

    for i in [0:reps.size] do
      let jr := reps[i]!
      let lbl := s!"replicates[{i}]"
      let repNum ← asNat s!"{lbl}.replicate" (← getField lbl jr "replicate")
      let rSeed ← asNat s!"{lbl}.seed" (← getField lbl jr "seed")
      let rInitRand ← asInt s!"{lbl}.initialRandomState" (← getField lbl jr "initialRandomState")
      if ver <= 3 then
        let _rFinalRand ← asInt s!"{lbl}.finalRandomState" (← getField lbl jr "finalRandomState")
      let unm ← asNat s!"{lbl}.unmatchedPairings" (← getField lbl jr "unmatchedPairings")
      if unm > 0 then nonzeroUnm := nonzeroUnm + 1
      let initIdsJson ← asArr s!"{lbl}.initialInfectedIds" (← getField lbl jr "initialInfectedIds")
      let mut initA : Nat := 0
      let mut initB : Nat := 0
      let mut initSeen : Std.HashSet Nat := {}
      for jid in initIdsJson do
        let nid ← asNat s!"{lbl}.initialInfectedIds[]" jid
        if initSeen.contains nid then
          v := v.push s!"[DUPLICATE_NODE_ID] {lbl}: duplicate initialInfectedId {nid}"
        else
          initSeen := initSeen.insert nid
        if nid < nA then initA := initA + 1
        else if nid < nA + nB then initB := initB + 1
        else v := v.push s!"[INVALID_NODE_ID] {lbl}: initialInfectedId {nid} >= {nA + nB}"

      if repNum != i + 1 then
        v := v.push s!"[REPLICATE_INDEX_MISMATCH] {lbl}: replicate={repNum}, expected={i + 1}"
      let expSeed := replicateSeed baseSeed i
      if rSeed != expSeed then
        v := v.push s!"[REPLICATE_SEED_MISMATCH] {lbl}: seed={rSeed}, expected={expSeed}"
      let expInitRand := initialRandomStateU32 (Int.ofNat rSeed)
      if normalizeUInt32 rInitRand != expInitRand then
        v := v.push s!"[INITIAL_RANDOM_STATE_MISMATCH] {lbl}: got={normalizeUInt32 rInitRand}, expected={expInitRand}"

      let fm ← getField lbl jr "finalMetrics"
      let fStep ← asNat s!"{lbl}.finalMetrics.step" (← getField s!"{lbl}.finalMetrics" fm "step")
      if fStep != stepsPerRep then
        v := v.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}: step={fStep}, expected={stepsPerRep}"
      let mEligA ← asNat s!"{lbl}.eligibleA" (← getField s!"{lbl}.finalMetrics" fm "eligibleA")
      let mEligB ← asNat s!"{lbl}.eligibleB" (← getField s!"{lbl}.finalMetrics" fm "eligibleB")
      let mCross ← asNat s!"{lbl}.crossEdges" (← getField s!"{lbl}.finalMetrics" fm "crossEdges")
      let mWithin ← asNat s!"{lbl}.withinEdges" (← getField s!"{lbl}.finalMetrics" fm "withinEdges")
      let mDisc ← asNat s!"{lbl}.discordantEdges" (← getField s!"{lbl}.finalMetrics" fm "discordantEdges")
      let mGap ← asFloatForGate s!"{lbl}.gap" (← getField s!"{lbl}.finalMetrics" fm "gap")
      if mEligA != nA - initA then
        v := v.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}: eligibleA={mEligA}, expected={nA - initA}"
      if mEligB != nB - initB then
        v := v.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}: eligibleB={mEligB}, expected={nB - initB}"
      if mDisc > mCross + mWithin then
        v := v.push s!"[EDGE_PARTITION_MISMATCH] {lbl}: discordantEdges={mDisc} > crossEdges+withinEdges={mCross + mWithin}"

      let checkRepGroup (gName : String) (expN expInit : Nat) (v0 : Array String) :
          Except String (Array String × Float × Float) := do
        let mut vg := v0
        let mg ← getField s!"{lbl}.finalMetrics" fm gName
        let gn ← asNat s!"{lbl}.{gName}.n" (← getField gName mg "n")
        let gInf ← asNat s!"{lbl}.{gName}.infected" (← getField gName mg "infected")
        let gRec ← if isV2 then asNat s!"{lbl}.{gName}.recovered" (← getField gName mg "recovered") else pure 0
        let gEver ← if isV2 then asNat s!"{lbl}.{gName}.everInfected" (← getField gName mg "everInfected") else pure gInf
        let gCum ← asNat s!"{lbl}.{gName}.cumulative" (← getField gName mg "cumulative")
        let gIso ← asNat s!"{lbl}.{gName}.isolated" (← getField gName mg "isolated")
        let gPrev ← asFloatForGate s!"{lbl}.{gName}.prevalence" (← getField gName mg "prevalence")
        let gCumR ← asFloatForGate s!"{lbl}.{gName}.cumulativeRate" (← getField gName mg "cumulativeRate")
        let gNextR ← asFloatForGate s!"{lbl}.{gName}.nextRisk" (← getField gName mg "nextRisk")
        let gExp ← asFloatForGate s!"{lbl}.{gName}.exposure" (← getField gName mg "exposure")
        let gAvgD ← asFloatForGate s!"{lbl}.{gName}.avgDegree" (← getField gName mg "avgDegree")
        let gAvgT ← asFloatForGate s!"{lbl}.{gName}.avgTargetDegree" (← getField gName mg "avgTargetDegree")
        let gMix ← asFloatForGate s!"{lbl}.{gName}.mixing" (← getField gName mg "mixing")
        if gn != expN then vg := vg.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}.{gName}.n={gn}, expected={expN}"
        if isV2 then
          if gEver != gInf + gRec then
            vg := vg.push s!"[SIR_PARTITION_MISMATCH] {lbl}.{gName}: everInfected={gEver} != infected({gInf}) + recovered({gRec})"
          if gEver != expInit + gCum then
            vg := vg.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}.{gName}: everInfected={gEver} != initial({expInit}) + cumulative({gCum})"
        else
          if gInf != expInit + gCum then
            vg := vg.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}.{gName}: infected={gInf} != initial({expInit}) + cumulative({gCum})"
        let elig := expN - expInit
        if gCum > elig then
          vg := vg.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}.{gName}: cumulative={gCum} > eligible={elig}"
        if gIso > expN then
          vg := vg.push s!"[REPLICATE_METRICS_MISMATCH] {lbl}.{gName}: isolated={gIso} > n={expN}"
        let expPrev := if expN > 0 then Float.ofNat gInf / Float.ofNat expN else 0.0
        let expCumR := if elig > 0 then Float.ofNat gCum / Float.ofNat elig else 0.0
        vg := checkFiniteAndApprox vg "[REPLICATE_METRICS_MISMATCH]" s!"{lbl}.{gName}.prevalence" gPrev expPrev tolRate
        vg := checkFiniteAndApprox vg "[REPLICATE_METRICS_MISMATCH]" s!"{lbl}.{gName}.cumulativeRate" gCumR expCumR tolRate
        vg := checkFiniteUnit vg s!"{lbl}.{gName}.nextRisk" gNextR
        vg := checkFiniteUnit vg s!"{lbl}.{gName}.exposure" gExp
        vg := checkFiniteUnit vg s!"{lbl}.{gName}.mixing" gMix
        if !isFiniteF gAvgD || gAvgD < 0.0 then vg := vg.push s!"[NON_FINITE_VALUE] {lbl}.{gName}.avgDegree: {gAvgD}"
        if !isFiniteF gAvgT || gAvgT < 0.0 then vg := vg.push s!"[NON_FINITE_VALUE] {lbl}.{gName}.avgTargetDegree: {gAvgT}"
        if isFiniteF gAvgD && isFiniteF gAvgT && gAvgD > gAvgT + tolRate then
          vg := vg.push s!"[DEGREE_OVER_TARGET] {lbl}.{gName}: avgDegree={gAvgD} > avgTargetDegree={gAvgT}"
        return (vg, expPrev, expCumR)

      let (vA, prevA, cumRateA) ← checkRepGroup "A" nA initA v
      let (vB, prevB, cumRateB) ← checkRepGroup "B" nB initB vA
      v := checkFiniteAndApprox vB "[REPLICATE_METRICS_MISMATCH]" s!"{lbl}.gap" mGap (cumRateA - cumRateB) tolRate
      gaps := gaps.push (cumRateA - cumRateB)
      finalA := finalA.push cumRateA
      finalB := finalB.push cumRateB

      let histArr ← asArr s!"{lbl}.history" (← getField lbl jr "history")
      v ← checkHistoryArray histArr stepsPerRep cumRateA cumRateB prevA prevB (recRate > 0.0) isV2 s!"{lbl}.history" v

      if isV3 then
        let fInfJson ← asArr s!"{lbl}.finalInfectedIds" (← getField lbl jr "finalInfectedIds")
        let fRecJson ← asArr s!"{lbl}.finalRecoveredIds" (← getField lbl jr "finalRecoveredIds")
        let evJson ← asArr s!"{lbl}.infectionEvents" (← getField lbl jr "infectionEvents")
        let events ← parseInfectionEvents s!"{lbl}.infectionEvents" evJson
        let mA ← getField s!"{lbl}.finalMetrics" fm "A"
        let mB ← getField s!"{lbl}.finalMetrics" fm "B"
        let totInf := (← asNat s!"{lbl}.A.infected" (← getField "A" mA "infected")) +
          (← asNat s!"{lbl}.B.infected" (← getField "B" mB "infected"))
        let totRec := (← asNat s!"{lbl}.A.recovered" (← getField "A" mA "recovered")) +
          (← asNat s!"{lbl}.B.recovered" (← getField "B" mB "recovered"))
        let totCum := (← asNat s!"{lbl}.A.cumulative" (← getField "A" mA "cumulative")) +
          (← asNat s!"{lbl}.B.cumulative" (← getField "B" mB "cumulative"))
        if fInfJson.size != totInf then
          v := v.push s!"[CURRENT_INFECTED_IDS_MISMATCH] {lbl}: finalInfectedIds={fInfJson.size}, expected={totInf}"
        if fRecJson.size != totRec then
          v := v.push s!"[SIR_PARTITION_MISMATCH] {lbl}: finalRecoveredIds={fRecJson.size}, expected={totRec}"
        if events.size != totCum then
          v := v.push s!"[INFECTION_EVENT_COUNT_MISMATCH] {lbl}: events={events.size}, cumulative={totCum}"
        let mut seenEv : Std.HashSet Nat := {}
        for ev in events do
          if ev.step == 0 || ev.step > stepsPerRep || ev.nodeId == ev.sourceId ||
             ev.nodeId >= nA + nB || ev.sourceId >= nA + nB then
            v := v.push s!"[INFECTION_EVENT_INVALID] {lbl}: invalid event ({ev.step}, {ev.nodeId}, {ev.sourceId})"
          if seenEv.contains ev.nodeId then
            v := v.push s!"[INFECTION_EVENT_DUPLICATE_NODE] {lbl}: duplicate nodeId={ev.nodeId}"
          else
            seenEv := seenEv.insert ev.nodeId

    -- Verify summary statistics
    let summ ← getField "root" doc "summary"
    let sMeanGap ← asFloatForGate "summary.meanGap" (← getField "summary" summ "meanGap")
    let sQ05 ← asFloatForGate "summary.gapQuantile05" (← getField "summary" summ "gapQuantile05")
    let sQ95 ← asFloatForGate "summary.gapQuantile95" (← getField "summary" summ "gapQuantile95")
    let sMeanA ← asFloatForGate "summary.meanFinalA" (← getField "summary" summ "meanFinalA")
    let sMeanB ← asFloatForGate "summary.meanFinalB" (← getField "summary" summ "meanFinalB")
    let sumArr (xs : Array Float) : Float := xs.foldl (· + ·) 0.0
    let expMeanGap := sumArr gaps / Float.ofNat gaps.size
    let expMeanA := sumArr finalA / Float.ofNat finalA.size
    let expMeanB := sumArr finalB / Float.ofNat finalB.size
    let sortedGaps := sortFloatArray gaps
    let expQ05 := (linearQuantile sortedGaps 0.05).getD (0.0 / 0.0)
    let expQ95 := (linearQuantile sortedGaps 0.95).getD (0.0 / 0.0)
    v := checkFiniteAndApprox v "[SUMMARY_MISMATCH]" "summary.meanGap" sMeanGap expMeanGap tolMean
    v := checkFiniteAndApprox v "[SUMMARY_MISMATCH]" "summary.meanFinalA" sMeanA expMeanA tolMean
    v := checkFiniteAndApprox v "[SUMMARY_MISMATCH]" "summary.meanFinalB" sMeanB expMeanB tolMean
    v := checkFiniteAndApprox v "[SUMMARY_MISMATCH]" "summary.gapQuantile05" sQ05 expQ05 tolMean
    v := checkFiniteAndApprox v "[SUMMARY_MISMATCH]" "summary.gapQuantile95" sQ95 expQ95 tolMean

    let summary :=
      s!"baseSeed={baseSeed} replicates={reps.size} steps={stepsPerRep} " ++
      s!"N={nA + nB} (A={nA}, B={nB}) meanGap={expMeanGap} q05={expQ05} q95={expQ95} " ++
      s!"nonzeroUnmatched={nonzeroUnm}/{reps.size}"
    return (v, summary)

  match check with
  | .error e => throw <| IO.userError s!"schema/parse error in '{path}': {e}"
  | .ok (violations, summary) =>
    if violations.isEmpty then
      return (0, s!"CERTIFIED: PASS [certify-experiment]\n  {summary}")
    else
      let lines := violations.toList.map (fun s => s!"  - {s}")
      return (1, s!"CERTIFIED: FAIL [certify-experiment] ({violations.size} violations)\n" ++
        String.intercalate "\n" lines)

/-! ## Subcommand 3: `certify-csv <export.csv>` -/

private def certifyCsv (path : String) : IO (UInt32 × String) := do
  let content ← IO.FS.readFile path
  let rawLines := (content.splitOn "\n").map (fun s => s.trimAscii.toString) |>.filter (fun s => !s.isEmpty)
  let dataLines := rawLines.filter (fun s => !s.startsWith "#")
  let metaLines := rawLines.filter (fun s => s.startsWith "#")
  match dataLines with
  | [] => throw <| IO.userError s!"CSV parse error in '{path}': missing header row"
  | header :: rows =>
    let expectedHdr := "step,new_infection_A,new_infection_B,total_infected_A,total_infected_B"
    let mut v : Array String := #[]
    if header != expectedHdr then
      throw <| IO.userError s!"CSV parse error in '{path}': header='{header}', expected='{expectedHdr}'"
    if rows.isEmpty then
      v := v.push "[EMPTY_INPUT] CSV has header only (0 data rows)"
      return (1, s!"CERTIFIED: FAIL [certify-csv] (1 violation)\n  - {v[0]!}")
    let mut prevCA : Float := 0.0
    let mut prevCB : Float := 0.0
    let mut prevPA : Float := 0.0
    let mut prevPB : Float := 0.0
    let mut idx : Nat := 0
    for ln in rows do
      let cols := ln.splitOn ","
      if cols.length != 5 then
        throw <| IO.userError s!"CSV parse error at row {idx}: expected 5 columns, got {cols.length}"
      let step ← match cols[0]!.toNat? with
        | some n => pure n
        | none => throw <| IO.userError s!"CSV parse error at row {idx}: invalid step '{cols[0]!}'"
      let parseF (colName raw : String) : IO Float :=
        let t := raw.trimAscii.toString
        if t == "NaN" || t == "nan" then pure (0.0 / 0.0)
        else if t == "Infinity" || t == "Inf" || t == "+Infinity" then pure Float.inf
        else if t == "-Infinity" || t == "-Inf" then pure (-Float.inf)
        else match JsonLite.parseFloatRaw t with
          | .ok f => pure f
          | .error e => throw <| IO.userError s!"CSV parse error at row {idx} ({colName}): {e}"
      let cA ← parseF "new_infection_A" cols[1]!
      let cB ← parseF "new_infection_B" cols[2]!
      let pA ← parseF "total_infected_A" cols[3]!
      let pB ← parseF "total_infected_B" cols[4]!
      if step != idx then
        v := v.push s!"[HISTORY_STEP_GAP] row {idx}: step={step}, expected={idx}"
      v := checkFiniteUnit v s!"row[{idx}].new_infection_A" cA
      v := checkFiniteUnit v s!"row[{idx}].new_infection_B" cB
      v := checkFiniteUnit v s!"row[{idx}].total_infected_A" pA
      v := checkFiniteUnit v s!"row[{idx}].total_infected_B" pB
      if idx == 0 then
        if isFiniteF cA && cA.abs > tolCsv then
          v := v.push s!"[HISTORY_T0_CUMULATIVE] row 0: new_infection_A={cA} != 0"
        if isFiniteF cB && cB.abs > tolCsv then
          v := v.push s!"[HISTORY_T0_CUMULATIVE] row 0: new_infection_B={cB} != 0"
      else
        if isFiniteF cA && isFiniteF prevCA && cA + tolCsv < prevCA then
          v := v.push s!"[HISTORY_NON_MONOTONE] row {idx}: new_infection_A dropped {prevCA} -> {cA}"
        if isFiniteF cB && isFiniteF prevCB && cB + tolCsv < prevCB then
          v := v.push s!"[HISTORY_NON_MONOTONE] row {idx}: new_infection_B dropped {prevCB} -> {cB}"
        if isFiniteF pA && isFiniteF prevPA && pA + tolCsv < prevPA then
          v := v.push s!"[HISTORY_NON_MONOTONE] row {idx}: total_infected_A dropped {prevPA} -> {pA}"
        if isFiniteF pB && isFiniteF prevPB && pB + tolCsv < prevPB then
          v := v.push s!"[HISTORY_NON_MONOTONE] row {idx}: total_infected_B dropped {prevPB} -> {pB}"
      if isFiniteF cA && isFiniteF pA && cA > pA + tolCsv then
        v := v.push s!"[PREV_LT_CUMRATE] row {idx}: new_infection_A={cA} > total_infected_A={pA}"
      if isFiniteF cB && isFiniteF pB && cB > pB + tolCsv then
        v := v.push s!"[PREV_LT_CUMRATE] row {idx}: new_infection_B={cB} > total_infected_B={pB}"
      prevCA := cA; prevCB := cB; prevPA := pA; prevPB := pB
      idx := idx + 1
    if v.isEmpty then
      return (0, s!"CERTIFIED: PASS [certify-csv]\n  rows={idx} metaLines={metaLines.length} displayTol={tolCsv}")
    else
      let lines := v.toList.map (fun s => s!"  - {s}")
      return (1, s!"CERTIFIED: FAIL [certify-csv] ({v.size} violations)\n" ++
        String.intercalate "\n" lines)

/-! ## Subcommand 4: `certify-replay <scenario.json>` (Differential Recomputation) -/

private def certifyReplay (path : String) : IO (UInt32 × String) := do
  let content ← IO.FS.readFile path
  let doc ← match JsonLite.parse content with
    | .ok j => pure j
    | .error e => throw <| IO.userError s!"JSON parse error in '{path}': {e}"

  let check : Except String (Array String × String) := do
    let mut v : Array String := #[]
    let fmt ← asStr "format" (← getField "root" doc "format")
    if fmt != "network-atlas-scenario" then
      v := v.push s!"[FORMAT_MISMATCH] format='{fmt}', expected='network-atlas-scenario'"
    let ver ← asNat "version" (← getField "root" doc "version")
    if ver != 1 && ver != 2 && ver != 3 && ver != 4 && ver != 5 && ver != 6 && ver != 7 then
      v := v.push s!"[VERSION_MISMATCH] version={ver}, expected=1, 2, 3, 4, 5, 6, or 7"
    let isV2 := ver >= 2
    let isV3 := ver >= 3
    let isV7 := ver >= 7

    let scen ← getField "root" doc "scenario"
    let seed ← asInt "scenario.seed" (← getField "scenario" scen "seed")
    let jp ← getField "scenario" scen "parameters"
    let nA ← asNat "parameters.nA" (← getField "parameters" jp "nA")
    let nB ← asNat "parameters.nB" (← getField "parameters" jp "nB")
    let kA ← asNat "parameters.kA" (← getField "parameters" jp "kA")
    let kB ← asNat "parameters.kB" (← getField "parameters" jp "kB")
    let sA ← asFloatForGate "parameters.sA" (← getField "parameters" jp "sA")
    let sB ← asFloatForGate "parameters.sB" (← getField "parameters" jp "sB")
    let cA ← asFloatForGate "parameters.cA" (← getField "parameters" jp "cA")
    let cB ← asFloatForGate "parameters.cB" (← getField "parameters" jp "cB")
    let pA ← asFloatForGate "parameters.pA" (← getField "parameters" jp "pA")
    let pB ← asFloatForGate "parameters.pB" (← getField "parameters" jp "pB")
    let ip ← parseInterventionParams ver jp
    let protEff := ip.protectionEffectiveness
    let recRate := ip.recoveryRate
    let edgeChurn := ip.edgeChurn
    if ver >= 4 then
      let prng ← asStr "scenario.prng" (← getField "scenario" scen "prng")
      let expPrng := if ver >= 6 && edgeChurn > 0.0 then "counter-fmix32-step-v1" else "counter-fmix32-age-v1"
      if prng != expPrng then
        v := v.push s!"[PRNG_MISMATCH] scenario.prng='{prng}', expected='{expPrng}'"
    if nA == 0 && nB == 0 then
      v := v.push "[EMPTY_INPUT] scenario has zero nodes"
      return (v, "EMPTY")
    if !isFiniteF sA || !isFiniteF sB || !isFiniteF cA || !isFiniteF cB || !isFiniteF pA || !isFiniteF pB || !isFiniteF protEff || !isFiniteF ip.protectionInEffectiveness || !isFiniteF ip.protectionOutEffectiveness || !isFiniteF recRate || !isFiniteF edgeChurn then
      v := v.push "[NON_FINITE_VALUE] non-finite parameter in scenario.parameters"
      return (v, "NON_FINITE")
    if protEff < 0.0 || protEff > 1.0 then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionEffectiveness: value {protEff} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if isV7 && (ip.protectionInEffectiveness < 0.0 || ip.protectionInEffectiveness > 1.0) then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionInEffectiveness: value {ip.protectionInEffectiveness} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if isV7 && (ip.protectionOutEffectiveness < 0.0 || ip.protectionOutEffectiveness > 1.0) then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionOutEffectiveness: value {ip.protectionOutEffectiveness} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if edgeChurn < 0.0 || edgeChurn > 1.0 then
      v := v.push s!"[OUT_OF_RANGE] parameters.edgeChurn: value {edgeChurn} outside [0, 1]"
      return (v, "OUT_OF_RANGE")

    let params : SimParams := {
      nA, nB, sA, sB, cA, cB, kA, kB, pA, pB,
      protectionBudget := ip.protectionBudget, protectionRule := ip.protectionRule,
      protectionDirection := ip.protectionDirection, protectionEffectiveness := protEff,
      protectionInBudget := ip.protectionInBudget, protectionInRule := ip.protectionInRule,
      protectionInEffectiveness := ip.protectionInEffectiveness,
      protectionOutBudget := ip.protectionOutBudget, protectionOutRule := ip.protectionOutRule,
      protectionOutEffectiveness := ip.protectionOutEffectiveness,
      recoveryRate := recRate, edgeChurn := edgeChurn
    }
    let initCond ← getField "root" doc "initialConditions"
    let expInitRand ← asInt "initialConditions.randomState" (← getField "initialConditions" initCond "randomState")
    let initIdsJson ← asArr "initialConditions.infectedIds" (← getField "initialConditions" initCond "infectedIds")
    let mut expInitIds : Array Nat := #[]
    for jid in initIdsJson do expInitIds := expInitIds.push (← asNat "initialConditions.infectedIds[]" jid)

    let curr ← getField "root" doc "current"
    let step ← asNat "current.step" (← getField "current" curr "step")
    let expCurrRandOpt ← if ver <= 3 then
      pure (some (← asInt "current.randomState" (← getField "current" curr "randomState")))
    else
      pure none
    let expUnmatched ← asNat "current.unmatchedPairings" (← getField "current" curr "unmatchedPairings")
    let currIdsJson ← asArr "current.infectedIds" (← getField "current" curr "infectedIds")
    let mut expCurrIds : Array Nat := #[]
    for jid in currIdsJson do expCurrIds := expCurrIds.push (← asNat "current.infectedIds[]" jid)

    let net ← getField "root" doc "network"
    let nodesJson ← asArr "network.nodes" (← getField "network" net "nodes")
    let edgesJson ← asArr "network.edges" (← getField "network" net "edges")

    -- Recompute the entire network and outbreak trajectory inside Lean
    let replayed := runStepsVersion ver (buildNetwork params seed) step
    let rc := computeCounts replayed

    if replayed.initRandomState != normalizeUInt32 expInitRand then
      v := v.push s!"[REPLAY_INIT_RANDOM_MISMATCH] replayed={replayed.initRandomState}, exported={normalizeUInt32 expInitRand}"
    if sortNatList replayed.initialIds != sortNatList expInitIds then
      v := v.push s!"[REPLAY_INIT_IDS_MISMATCH] replayed={replayed.initialIds.size}, exported={expInitIds.size}"
    if replayed.unmatched != expUnmatched then
      v := v.push s!"[REPLAY_UNMATCHED_MISMATCH] replayed={replayed.unmatched}, exported={expUnmatched}"
    match expCurrRandOpt with
    | some expCurrRand =>
      if replayed.rngState != normalizeUInt32 expCurrRand then
        v := v.push s!"[REPLAY_RNG_STATE_MISMATCH] replayed={replayed.rngState}, exported={normalizeUInt32 expCurrRand}"
    | none => pure ()

    -- Compare exact canonical edge sets
    let mut repEdgeSet : Std.HashSet (Nat × Nat) := {}
    for (a, b) in replayed.edges do repEdgeSet := repEdgeSet.insert (edgeCanonical a b)
    let mut expEdgeSet : Std.HashSet (Nat × Nat) := {}
    for i in [0:edgesJson.size] do
      let je ← asArr s!"edges[{i}]" edgesJson[i]!
      if je.size != 2 then throw s!"edges[{i}] must be a 2-element array"
      let a ← asNat s!"edges[{i}][0]" je[0]!
      let b ← asNat s!"edges[{i}][1]" je[1]!
      expEdgeSet := expEdgeSet.insert (edgeCanonical a b)
    let mut edgeDiff : Nat := 0
    for k in repEdgeSet.toList do
      if !expEdgeSet.contains k then edgeDiff := edgeDiff + 1
    for k in expEdgeSet.toList do
      if !repEdgeSet.contains k then edgeDiff := edgeDiff + 1
    if edgesJson.size != replayed.edges.size || edgeDiff > 0 then
      v := v.push s!"[REPLAY_EDGES_MISMATCH] replayed={replayed.edges.size}, exported={edgesJson.size}, symmetricDiff={edgeDiff}"

    -- Compare degreeTarget and infectedAt per node
    let mut degDiff : Nat := 0
    let mut infAtDiff : Nat := 0
    let mut repCurrIds : Array Nat := #[]
    for i in [0:replayed.infected.size] do
      if replayed.infected[i]! then repCurrIds := repCurrIds.push i
    if sortNatList repCurrIds != sortNatList expCurrIds then
      v := v.push s!"[REPLAY_INFECTED_IDS_MISMATCH] replayed={repCurrIds.size}, exported={expCurrIds.size}"
    if nodesJson.size != nA + nB then
      v := v.push s!"[NODE_COUNT_MISMATCH] exported={nodesJson.size}, expected={nA + nB}"
    else
      for i in [0:nodesJson.size] do
        let jn := nodesJson[i]!
        let nid ← asNat s!"nodes[{i}].id" (← getField s!"nodes[{i}]" jn "id")
        let degT ← asNat s!"nodes[{i}].degreeTarget" (← getField s!"nodes[{i}]" jn "degreeTarget")
        let infAt ← asOptNat s!"nodes[{i}].infectedAt" (← getField s!"nodes[{i}]" jn "infectedAt")
        if isV2 then
          let recAt ← asOptNat s!"nodes[{i}].recoveredAt" (← getField s!"nodes[{i}]" jn "recoveredAt")
          let isProt ← asBool s!"nodes[{i}].protected" (← getField s!"nodes[{i}]" jn "protected")
          if nid < replayed.recoveredAt.size && recAt != replayed.recoveredAt[nid]! then
            infAtDiff := infAtDiff + 1
            if infAtDiff ≤ 3 then
              v := v.push s!"[REPLAY_RECOVERED_AT_MISMATCH] node {nid}: replayed={repr replayed.recoveredAt[nid]!}, exported={repr recAt}"
          if nid < replayed.isProtected.size && isProt != replayed.isProtected[nid]! then
            infAtDiff := infAtDiff + 1
            if infAtDiff ≤ 3 then
              v := v.push s!"[REPLAY_PROTECTED_MISMATCH] node {nid}: replayed={replayed.isProtected[nid]!}, exported={isProt}"
          if isV7 then
            let isProtIn ← asBool s!"nodes[{i}].protectedIn" (← getField s!"nodes[{i}]" jn "protectedIn")
            let isProtOut ← asBool s!"nodes[{i}].protectedOut" (← getField s!"nodes[{i}]" jn "protectedOut")
            if nid < replayed.isProtectedIn.size && isProtIn != replayed.isProtectedIn[nid]! then
              infAtDiff := infAtDiff + 1
              if infAtDiff ≤ 3 then
                v := v.push s!"[REPLAY_PROTECTED_MISMATCH] node {nid}.protectedIn: replayed={replayed.isProtectedIn[nid]!}, exported={isProtIn}"
            if nid < replayed.isProtectedOut.size && isProtOut != replayed.isProtectedOut[nid]! then
              infAtDiff := infAtDiff + 1
              if infAtDiff ≤ 3 then
                v := v.push s!"[REPLAY_PROTECTED_MISMATCH] node {nid}.protectedOut: replayed={replayed.isProtectedOut[nid]!}, exported={isProtOut}"
        if nid < replayed.degreeTargets.size && degT != replayed.degreeTargets[nid]! then
          degDiff := degDiff + 1
          if degDiff ≤ 3 then
            v := v.push s!"[REPLAY_DEGREE_TARGET_MISMATCH] node {nid}: replayed={replayed.degreeTargets[nid]!}, exported={degT}"
        if nid < replayed.infectedAt.size && infAt != replayed.infectedAt[nid]! then
          infAtDiff := infAtDiff + 1
          if infAtDiff ≤ 3 then
            v := v.push s!"[REPLAY_INFECTED_AT_MISMATCH] node {nid}: replayed={repr replayed.infectedAt[nid]!}, exported={repr infAt}"
    if degDiff > 3 then v := v.push s!"[REPLAY_DEGREE_TARGET_MISMATCH] ... {degDiff} total mismatches"
    if infAtDiff > 3 then v := v.push s!"[REPLAY_INFECTED_AT_MISMATCH] ... {infAtDiff} total mismatches"

    -- Compare exact counts inside metrics
    let m ← getField "current" curr "metrics"
    let mA ← getField "metrics" m "A"
    let mB ← getField "metrics" m "B"
    let eInfA ← asNat "metrics.A.infected" (← getField "metrics.A" mA "infected")
    let eCumA ← asNat "metrics.A.cumulative" (← getField "metrics.A" mA "cumulative")
    let eInfB ← asNat "metrics.B.infected" (← getField "metrics.B" mB "infected")
    let eCumB ← asNat "metrics.B.cumulative" (← getField "metrics.B" mB "cumulative")
    let eCross ← asNat "metrics.crossEdges" (← getField "metrics" m "crossEdges")
    let eWithin ← asNat "metrics.withinEdges" (← getField "metrics" m "withinEdges")
    let eDisc ← asNat "metrics.discordantEdges" (← getField "metrics" m "discordantEdges")
    if eInfA != rc.infA || eCumA != rc.cumA || eInfB != rc.infB || eCumB != rc.cumB then
      v := v.push s!"[REPLAY_METRICS_MISMATCH] replayed=(infA={rc.infA},cumA={rc.cumA},infB={rc.infB},cumB={rc.cumB}), exported=(infA={eInfA},cumA={eCumA},infB={eInfB},cumB={eCumB})"
    if eCross != rc.crossEdges || eWithin != rc.withinEdges || eDisc != rc.discordant then
      v := v.push s!"[REPLAY_METRICS_MISMATCH] edges replayed=(cross={rc.crossEdges},within={rc.withinEdges},disc={rc.discordant}), exported=(cross={eCross},within={eWithin},disc={eDisc})"
    if isV3 then
      let evJson ← asArr "current.infectionEvents" (← getField "current" curr "infectionEvents")
      let expEvents ← parseInfectionEvents "current.infectionEvents" evJson
      if replayed.infectionEvents != expEvents then
        v := v.push s!"[REPLAY_INFECTION_EVENTS_MISMATCH] replayed={replayed.infectionEvents.size}, exported={expEvents.size}"

    let summary :=
      s!"seed={seed} step={step} N={nA + nB} |E|={replayed.edges.size} unmatched={replayed.unmatched} " ++
      s!"finalRng={replayed.rngState} infA={rc.infA} infB={rc.infB} boundaryDraws(<=1e-12)={replayed.boundaryDraws}"
    return (v, summary)

  match check with
  | .error e => throw <| IO.userError s!"schema/parse error in '{path}': {e}"
  | .ok (violations, summary) =>
    if violations.isEmpty then
      return (0, s!"CERTIFIED: PASS [certify-replay]\n  {summary}")
    else
      let lines := violations.toList.map (fun s => s!"  - {s}")
      return (1, s!"CERTIFIED: FAIL [certify-replay] ({violations.size} violations)\n" ++
        String.intercalate "\n" lines)

/-! ## Subcommand 5: `certify-experiment-replay <experiment.json>` -/

private def certifyExperimentReplay (path : String) : IO (UInt32 × String) := do
  let content ← IO.FS.readFile path
  let doc ← match JsonLite.parse content with
    | .ok j => pure j
    | .error e => throw <| IO.userError s!"JSON parse error in '{path}': {e}"

  let check : Except String (Array String × String) := do
    let mut v : Array String := #[]
    let fmt ← asStr "format" (← getField "root" doc "format")
    if fmt != "network-atlas-repeated-experiment" then
      v := v.push s!"[FORMAT_MISMATCH] format='{fmt}', expected='network-atlas-repeated-experiment'"
    let ver ← asNat "version" (← getField "root" doc "version")
    if ver != 1 && ver != 2 && ver != 3 && ver != 4 && ver != 5 && ver != 6 && ver != 7 then
      v := v.push s!"[VERSION_MISMATCH] version={ver}, expected=1, 2, 3, 4, 5, 6, or 7"
    let isV3 := ver >= 3
    let isV7 := ver >= 7
    let scen ← getField "root" doc "scenario"
    let baseSeed ← asNat "scenario.baseSeed" (← getField "scenario" scen "baseSeed")
    let jp ← getField "scenario" scen "parameters"
    let nA ← asNat "parameters.nA" (← getField "parameters" jp "nA")
    let nB ← asNat "parameters.nB" (← getField "parameters" jp "nB")
    let kA ← asNat "parameters.kA" (← getField "parameters" jp "kA")
    let kB ← asNat "parameters.kB" (← getField "parameters" jp "kB")
    let sA ← asFloatForGate "parameters.sA" (← getField "parameters" jp "sA")
    let sB ← asFloatForGate "parameters.sB" (← getField "parameters" jp "sB")
    let cA ← asFloatForGate "parameters.cA" (← getField "parameters" jp "cA")
    let cB ← asFloatForGate "parameters.cB" (← getField "parameters" jp "cB")
    let pA ← asFloatForGate "parameters.pA" (← getField "parameters" jp "pA")
    let pB ← asFloatForGate "parameters.pB" (← getField "parameters" jp "pB")
    let ip ← parseInterventionParams ver jp
    let protEff := ip.protectionEffectiveness
    let recRate := ip.recoveryRate
    let edgeChurn := ip.edgeChurn
    if ver >= 4 then
      let prng ← asStr "scenario.prng" (← getField "scenario" scen "prng")
      let expPrng := if ver >= 6 && edgeChurn > 0.0 then "counter-fmix32-step-v1" else "counter-fmix32-age-v1"
      if prng != expPrng then
        v := v.push s!"[PRNG_MISMATCH] scenario.prng='{prng}', expected='{expPrng}'"
    if nA == 0 && nB == 0 then
      v := v.push "[EMPTY_INPUT] experiment has zero nodes"
      return (v, "EMPTY")
    if !isFiniteF sA || !isFiniteF sB || !isFiniteF cA || !isFiniteF cB || !isFiniteF pA || !isFiniteF pB || !isFiniteF protEff || !isFiniteF ip.protectionInEffectiveness || !isFiniteF ip.protectionOutEffectiveness || !isFiniteF recRate || !isFiniteF edgeChurn then
      v := v.push "[NON_FINITE_VALUE] non-finite parameter in experiment.parameters"
      return (v, "NON_FINITE")
    if protEff < 0.0 || protEff > 1.0 then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionEffectiveness: value {protEff} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if isV7 && (ip.protectionInEffectiveness < 0.0 || ip.protectionInEffectiveness > 1.0) then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionInEffectiveness: value {ip.protectionInEffectiveness} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if isV7 && (ip.protectionOutEffectiveness < 0.0 || ip.protectionOutEffectiveness > 1.0) then
      v := v.push s!"[OUT_OF_RANGE] parameters.protectionOutEffectiveness: value {ip.protectionOutEffectiveness} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    if edgeChurn < 0.0 || edgeChurn > 1.0 then
      v := v.push s!"[OUT_OF_RANGE] parameters.edgeChurn: value {edgeChurn} outside [0, 1]"
      return (v, "OUT_OF_RANGE")
    let params : SimParams := {
      nA, nB, sA, sB, cA, cB, kA, kB, pA, pB,
      protectionBudget := ip.protectionBudget, protectionRule := ip.protectionRule,
      protectionDirection := ip.protectionDirection, protectionEffectiveness := protEff,
      protectionInBudget := ip.protectionInBudget, protectionInRule := ip.protectionInRule,
      protectionInEffectiveness := ip.protectionInEffectiveness,
      protectionOutBudget := ip.protectionOutBudget, protectionOutRule := ip.protectionOutRule,
      protectionOutEffectiveness := ip.protectionOutEffectiveness,
      recoveryRate := recRate, edgeChurn := edgeChurn
    }

    let design ← getField "root" doc "design"
    let stepsPerRep ← asNat "design.stepsPerReplicate" (← getField "design" design "stepsPerReplicate")
    let reps ← asArr "replicates" (← getField "root" doc "replicates")
    if reps.size == 0 || stepsPerRep == 0 then
      v := v.push "[EMPTY_INPUT] degenerate experiment (zero replicates or steps)"
      return (v, "EMPTY")

    let mut totalBoundary : Nat := 0
    let mut exactMatched : Nat := 0
    for i in [0:reps.size] do
      let jr := reps[i]!
      let lbl := s!"replicates[{i}]"
      let rSeed := replicateSeed baseSeed i
      let expSeed ← asNat s!"{lbl}.seed" (← getField lbl jr "seed")
      let expInitRand ← asInt s!"{lbl}.initialRandomState" (← getField lbl jr "initialRandomState")
      let expFinalRandOpt ← if ver <= 3 then
        pure (some (← asInt s!"{lbl}.finalRandomState" (← getField lbl jr "finalRandomState")))
      else
        pure none
      let expUnm ← asNat s!"{lbl}.unmatchedPairings" (← getField lbl jr "unmatchedPairings")
      let initIdsJson ← asArr s!"{lbl}.initialInfectedIds" (← getField lbl jr "initialInfectedIds")
      let mut expInitIds : Array Nat := #[]
      for jid in initIdsJson do expInitIds := expInitIds.push (← asNat s!"{lbl}.initialInfectedIds[]" jid)
      if expSeed != rSeed then
        v := v.push s!"[REPLICATE_SEED_MISMATCH] {lbl}: exported={expSeed}, expected={rSeed}"
      let replayed := runStepsVersion ver (buildNetwork params (Int.ofNat rSeed)) stepsPerRep
      let rc := computeCounts replayed
      totalBoundary := totalBoundary + replayed.boundaryDraws
      let mut repOk := true
      if replayed.initRandomState != normalizeUInt32 expInitRand then
        v := v.push s!"[REPLAY_INIT_RANDOM_MISMATCH] {lbl}: replayed={replayed.initRandomState}, exported={normalizeUInt32 expInitRand}"
        repOk := false
      if sortNatList replayed.initialIds != sortNatList expInitIds then
        v := v.push s!"[REPLAY_INIT_IDS_MISMATCH] {lbl}: replayed={replayed.initialIds.size}, exported={expInitIds.size}"
        repOk := false
      if replayed.unmatched != expUnm then
        v := v.push s!"[REPLAY_UNMATCHED_MISMATCH] {lbl}: replayed={replayed.unmatched}, exported={expUnm}"
        repOk := false
      match expFinalRandOpt with
      | some expFinalRand =>
        if replayed.rngState != normalizeUInt32 expFinalRand then
          v := v.push s!"[REPLAY_RNG_STATE_MISMATCH] {lbl}: replayed={replayed.rngState}, exported={normalizeUInt32 expFinalRand}"
          repOk := false
      | none => pure ()
      let fm ← getField lbl jr "finalMetrics"
      let mA ← getField s!"{lbl}.finalMetrics" fm "A"
      let mB ← getField s!"{lbl}.finalMetrics" fm "B"
      let eInfA ← asNat s!"{lbl}.A.infected" (← getField s!"{lbl}.A" mA "infected")
      let eCumA ← asNat s!"{lbl}.A.cumulative" (← getField s!"{lbl}.A" mA "cumulative")
      let eInfB ← asNat s!"{lbl}.B.infected" (← getField s!"{lbl}.B" mB "infected")
      let eCumB ← asNat s!"{lbl}.B.cumulative" (← getField s!"{lbl}.B" mB "cumulative")
      let eCross ← asNat s!"{lbl}.crossEdges" (← getField s!"{lbl}.finalMetrics" fm "crossEdges")
      let eWithin ← asNat s!"{lbl}.withinEdges" (← getField s!"{lbl}.finalMetrics" fm "withinEdges")
      let eDisc ← asNat s!"{lbl}.discordantEdges" (← getField s!"{lbl}.finalMetrics" fm "discordantEdges")
      if eInfA != rc.infA || eCumA != rc.cumA || eInfB != rc.infB || eCumB != rc.cumB ||
         eCross != rc.crossEdges || eWithin != rc.withinEdges || eDisc != rc.discordant then
        v := v.push s!"[REPLAY_METRICS_MISMATCH] {lbl}: replayed=(infA={rc.infA},cumA={rc.cumA},infB={rc.infB},cumB={rc.cumB},cross={rc.crossEdges},within={rc.withinEdges},disc={rc.discordant})"
        repOk := false
      if isV3 then
        let fInfJson ← asArr s!"{lbl}.finalInfectedIds" (← getField lbl jr "finalInfectedIds")
        let mut expFInf : Array Nat := #[]
        for jid in fInfJson do expFInf := expFInf.push (← asNat s!"{lbl}.finalInfectedIds[]" jid)
        let fRecJson ← asArr s!"{lbl}.finalRecoveredIds" (← getField lbl jr "finalRecoveredIds")
        let mut expFRec : Array Nat := #[]
        for jid in fRecJson do expFRec := expFRec.push (← asNat s!"{lbl}.finalRecoveredIds[]" jid)
        let mut repFInf : Array Nat := #[]
        let mut repFRec : Array Nat := #[]
        for idx in [0:replayed.infected.size] do
          if replayed.infected[idx]! then repFInf := repFInf.push idx
          if replayed.recovered[idx]! then repFRec := repFRec.push idx
        if sortNatList repFInf != sortNatList expFInf then
          v := v.push s!"[REPLAY_INFECTED_IDS_MISMATCH] {lbl}: replayed={repFInf.size}, exported={expFInf.size}"
          repOk := false
        if sortNatList repFRec != sortNatList expFRec then
          v := v.push s!"[REPLAY_RECOVERED_IDS_MISMATCH] {lbl}: replayed={repFRec.size}, exported={expFRec.size}"
          repOk := false
        let evJson ← asArr s!"{lbl}.infectionEvents" (← getField lbl jr "infectionEvents")
        let expEvents ← parseInfectionEvents s!"{lbl}.infectionEvents" evJson
        if replayed.infectionEvents != expEvents then
          v := v.push s!"[REPLAY_INFECTION_EVENTS_MISMATCH] {lbl}: replayed={replayed.infectionEvents.size}, exported={expEvents.size}"
          repOk := false
      if repOk then exactMatched := exactMatched + 1

    let summary :=
      s!"baseSeed={baseSeed} exactReplicates={exactMatched}/{reps.size} steps={stepsPerRep} " ++
      s!"N={nA + nB} totalBoundaryDraws(<=1e-12)={totalBoundary}"
    return (v, summary)

  match check with
  | .error e => throw <| IO.userError s!"schema/parse error in '{path}': {e}"
  | .ok (violations, summary) =>
    if violations.isEmpty then
      return (0, s!"CERTIFIED: PASS [certify-experiment-replay]\n  {summary}")
    else
      let lines := violations.toList.map (fun s => s!"  - {s}")
      return (1, s!"CERTIFIED: FAIL [certify-experiment-replay] ({violations.size} violations)\n" ++
        String.intercalate "\n" lines)

/-! ## Crash-Safe Entry Point (Exit 2 on CLI/IO/Parse Errors) -/

private def mainImpl (args : List String) : IO UInt32 := do
  match args with
  | ["certify-scenario", path] =>
    let (code, msg) ← certifyScenario path
    IO.println msg
    return code
  | ["certify-experiment", path] =>
    let (code, msg) ← certifyExperiment path
    IO.println msg
    return code
  | ["certify-csv", path] =>
    let (code, msg) ← certifyCsv path
    IO.println msg
    return code
  | ["certify-replay", path] =>
    let (code, msg) ← certifyReplay path
    IO.println msg
    return code
  | ["certify-experiment-replay", path] =>
    let (code, msg) ← certifyExperimentReplay path
    IO.println msg
    return code
  | _ =>
    IO.eprintln "Usage:"
    IO.eprintln "  network-atlas-certifier certify-scenario <scenario.json>"
    IO.eprintln "  network-atlas-certifier certify-experiment <experiment.json>"
    IO.eprintln "  network-atlas-certifier certify-csv <export.csv>"
    IO.eprintln "  network-atlas-certifier certify-replay <scenario.json>"
    IO.eprintln "  network-atlas-certifier certify-experiment-replay <experiment.json>"
    return 2

end PCNetworkAtlas.Certifier

def main (args : List String) : IO UInt32 := do
  try
    PCNetworkAtlas.Certifier.mainImpl args
  catch e =>
    IO.eprintln s!"ERROR: {e}"
    return 2
