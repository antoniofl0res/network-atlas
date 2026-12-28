/-
  JsonLite.lean
  Minimal zero-dependency, fuel-bounded RFC 8259 JSON parser in pure Lean 4 core.

  - Zero external packages, zero compiler imports, total recursion via explicit fuel.
  - Preserves exact numeric lexemes (`Json.num raw`) so integer checks use exact
    `Nat` / `Int` parsing while floating-point checks parse into IEEE-754 `Float`
    and reject non-finite values (`NaN`, `±Inf`).
  - Rejects malformed JSON syntax with byte-offset diagnostics (mapped to exit 2).
-/

namespace PCNetworkAtlas.JsonLite

/-- Parsed JSON AST. Numbers keep their exact raw decimal lexeme. -/
inductive Json where
  | null
  | bool (b : Bool)
  | num  (raw : String)
  | str  (s : String)
  | arr  (items : Array Json)
  | obj  (fields : Array (String × Json))
  deriving Repr, Inhabited

/-- Parser cursor over a UTF-8 `ByteArray`. -/
private structure Cursor where
  bytes : ByteArray
  pos   : Nat
  deriving Inhabited

private def isWs (b : UInt8) : Bool :=
  b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D

private def isDigit (b : UInt8) : Bool :=
  b >= 0x30 && b <= 0x39

private def hexDigit? (b : UInt8) : Option Nat :=
  if b >= 0x30 && b <= 0x39 then some (b.toNat - 0x30)
  else if b >= 0x41 && b <= 0x46 then some (b.toNat - 0x41 + 10)
  else if b >= 0x61 && b <= 0x66 then some (b.toNat - 0x61 + 10)
  else none

private def peek? (c : Cursor) : Option UInt8 :=
  if h : c.pos < c.bytes.size then some c.bytes[c.pos] else none

private def skipWs (c : Cursor) : Nat → Cursor
  | 0 => c
  | fuel + 1 =>
    match peek? c with
    | some b => if isWs b then skipWs { c with pos := c.pos + 1 } fuel else c
    | none => c

private def expectLit (c : Cursor) (lit : String) : Except String Cursor :=
  let lb := lit.toUTF8
  let rec loop (i : Nat) : Except String Cursor :=
    if h : i < lb.size then
      if h2 : c.pos + i < c.bytes.size then
        if c.bytes[c.pos + i] == lb[i] then
          loop (i + 1)
        else
          .error s!"expected '{lit}' at byte {c.pos}"
      else
        .error s!"unexpected EOF expecting '{lit}' at byte {c.pos}"
    else
      .ok { c with pos := c.pos + lb.size }
  termination_by lb.size - i
  loop 0

private def parseHex4 (c : Cursor) : Except String (Nat × Cursor) := do
  if c.pos + 4 > c.bytes.size then
    throw s!"truncated \\u escape at byte {c.pos}"
  let mut val : Nat := 0
  for i in [0:4] do
    match hexDigit? c.bytes[c.pos + i]! with
    | some d => val := val * 16 + d
    | none => throw s!"invalid hex digit in \\u escape at byte {c.pos + i}"
  pure (val, { c with pos := c.pos + 4 })

private def parseStringAux (c : Cursor) (acc : ByteArray) : Nat → Except String (String × Cursor)
  | 0 => .error s!"unterminated string or depth limit at byte {c.pos}"
  | fuel + 1 =>
    match peek? c with
    | none => .error s!"unterminated string at byte {c.pos}"
    | some 0x22 => -- '"'
      match String.fromUTF8? acc with
      | some s => .ok (s, { c with pos := c.pos + 1 })
      | none => .error s!"invalid UTF-8 sequence in string ending at byte {c.pos}"
    | some 0x5C => -- '\\'
      let c1 := { c with pos := c.pos + 1 }
      match peek? c1 with
      | none => .error s!"unterminated escape at byte {c1.pos}"
      | some 0x22 => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x22) fuel
      | some 0x5C => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x5C) fuel
      | some 0x2F => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x2F) fuel
      | some 0x62 => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x08) fuel
      | some 0x66 => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x0C) fuel
      | some 0x6E => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x0A) fuel
      | some 0x72 => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x0D) fuel
      | some 0x74 => parseStringAux { c1 with pos := c1.pos + 1 } (acc.push 0x09) fuel
      | some 0x75 =>
        match parseHex4 { c1 with pos := c1.pos + 1 } with
        | .error e => .error e
        | .ok (cp, c2) =>
          let ch := Char.ofNat cp
          parseStringAux c2 (acc ++ ch.toString.toUTF8) fuel
      | some _ => .error s!"invalid escape character at byte {c1.pos}"
    | some b =>
      if b < 0x20 then
        .error s!"unescaped control character in string at byte {c.pos}"
      else
        parseStringAux { c with pos := c.pos + 1 } (acc.push b) fuel

private def parseString (c : Cursor) (fuel : Nat) : Except String (String × Cursor) :=
  match peek? c with
  | some 0x22 => parseStringAux { c with pos := c.pos + 1 } ByteArray.empty fuel
  | _ => .error s!"expected '\"' at byte {c.pos}"

private def scanDigits (c : Cursor) : Nat → Cursor × Nat
  | 0 => (c, 0)
  | fuel + 1 =>
    match peek? c with
    | some b =>
      if isDigit b then
        let (c', n) := scanDigits { c with pos := c.pos + 1 } fuel
        (c', n + 1)
      else (c, 0)
    | none => (c, 0)

private def parseNumber (c : Cursor) (fuel : Nat) : Except String (String × Cursor) :=
  let start := c.pos
  let c1 :=
    match peek? c with
    | some 0x2D => { c with pos := c.pos + 1 }
    | _ => c
  let (c2, intDigits) := scanDigits c1 fuel
  if intDigits == 0 then
    .error s!"invalid number at byte {start}"
  else
    let c3E : Except String Cursor :=
      match peek? c2 with
      | some 0x2E => -- '.'
        let (c3, fracDigits) := scanDigits { c2 with pos := c2.pos + 1 } fuel
        if fracDigits == 0 then
          .error s!"invalid fractional part in number at byte {start}"
        else .ok c3
      | _ => .ok c2
    match c3E with
    | .error e => .error e
    | .ok c3 =>
      let c4E : Except String Cursor :=
        match peek? c3 with
        | some b =>
          if b == 0x65 || b == 0x45 then -- 'e' or 'E'
            let cSign :=
              match peek? { c3 with pos := c3.pos + 1 } with
              | some sb =>
                if sb == 0x2B || sb == 0x2D then { c3 with pos := c3.pos + 2 }
                else { c3 with pos := c3.pos + 1 }
              | none => { c3 with pos := c3.pos + 1 }
            let (c4, expDigits) := scanDigits cSign fuel
            if expDigits == 0 then
              .error s!"invalid exponent in number at byte {start}"
            else .ok c4
          else .ok c3
        | none => .ok c3
      match c4E with
      | .error e => .error e
      | .ok cEnd =>
        let slice := c.bytes.extract start cEnd.pos
        match String.fromUTF8? slice with
        | some s => .ok (s, cEnd)
        | none => .error s!"non-UTF8 bytes in number at byte {start}"

mutual
private def parseValue (c : Cursor) : Nat → Except String (Json × Cursor)
  | 0 => .error s!"nesting or size limit exceeded at byte {c.pos}"
  | fuel + 1 =>
    let c' := skipWs c (fuel + 1)
    match peek? c' with
    | none => .error s!"unexpected EOF at byte {c'.pos}"
    | some 0x6E => -- 'n'
      match expectLit c' "null" with
      | .ok c2 => .ok (.null, c2)
      | .error e => .error e
    | some 0x74 => -- 't'
      match expectLit c' "true" with
      | .ok c2 => .ok (.bool true, c2)
      | .error e => .error e
    | some 0x66 => -- 'f'
      match expectLit c' "false" with
      | .ok c2 => .ok (.bool false, c2)
      | .error e => .error e
    | some 0x22 => -- '"'
      match parseString c' fuel with
      | .ok (s, c2) => .ok (.str s, c2)
      | .error e => .error e
    | some 0x5B => -- '['
      let cInner := skipWs { c' with pos := c'.pos + 1 } fuel
      match peek? cInner with
      | some 0x5D => .ok (.arr #[], { cInner with pos := cInner.pos + 1 })
      | _ => parseArray cInner #[] fuel
    | some 0x7B => -- '{'
      let cInner := skipWs { c' with pos := c'.pos + 1 } fuel
      match peek? cInner with
      | some 0x7D => .ok (.obj #[], { cInner with pos := cInner.pos + 1 })
      | _ => parseObject cInner #[] fuel
    | some b =>
      if b == 0x2D || isDigit b then
        match parseNumber c' fuel with
        | .ok (raw, c2) => .ok (.num raw, c2)
        | .error e => .error e
      else
        .error s!"unexpected character (byte {b}) at offset {c'.pos}"

private def parseArray (c : Cursor) (acc : Array Json) : Nat → Except String (Json × Cursor)
  | 0 => .error s!"array nesting limit exceeded at byte {c.pos}"
  | fuel + 1 =>
    match parseValue c fuel with
    | .error e => .error e
    | .ok (v, c1) =>
      let acc' := acc.push v
      let c2 := skipWs c1 fuel
      match peek? c2 with
      | some 0x5D => .ok (.arr acc', { c2 with pos := c2.pos + 1 })
      | some 0x2C => parseArray { c2 with pos := c2.pos + 1 } acc' fuel
      | _ => .error s!"expected ',' or ']' in array at byte {c2.pos}"

private def parseObject (c : Cursor) (acc : Array (String × Json)) :
    Nat → Except String (Json × Cursor)
  | 0 => .error s!"object nesting limit exceeded at byte {c.pos}"
  | fuel + 1 =>
    let c1 := skipWs c fuel
    match parseString c1 fuel with
    | .error e => .error e
    | .ok (key, c2) =>
      let c3 := skipWs c2 fuel
      match peek? c3 with
      | some 0x3A => -- ':'
        match parseValue { c3 with pos := c3.pos + 1 } fuel with
        | .error e => .error e
        | .ok (v, c4) =>
          let acc' := acc.push (key, v)
          let c5 := skipWs c4 fuel
          match peek? c5 with
          | some 0x7D => .ok (.obj acc', { c5 with pos := c5.pos + 1 })
          | some 0x2C => parseObject { c5 with pos := c5.pos + 1 } acc' fuel
          | _ => .error s!"expected ',' or '}}' in object at byte {c5.pos}"
      | _ => .error s!"expected ':' after object key '{key}' at byte {c3.pos}"
end

/-- Parse a complete JSON document from a `String`. -/
def parse (input : String) : Except String Json :=
  let bytes := input.toUTF8
  let fuel := bytes.size + 64
  match parseValue { bytes, pos := 0 } fuel with
  | .error e => .error e
  | .ok (val, cEnd) =>
    let cTail := skipWs cEnd fuel
    if cTail.pos == bytes.size then
      .ok val
    else
      .error s!"trailing content after JSON value at byte {cTail.pos}"

/-! ## Numeric Conversion Helpers -/

/-- Parse decimal JSON lexeme into IEEE-754 `Float` (handles scientific notation). -/
def parseFloatRaw (raw : String) : Except String Float :=
  let s := raw.trimAscii.toString
  if s.isEmpty then .error "empty numeric string"
  else
    let chars := s.toList
    let (neg, rest0) :=
      match chars with
      | '-' :: tl => (true, tl)
      | '+' :: tl => (false, tl)
      | _         => (false, chars)
    let splitExp (cs : List Char) : List Char × Int :=
      let rec go (acc : List Char) (rs : List Char) : List Char × Int :=
        match rs with
        | [] => (acc.reverse, 0)
        | 'e' :: tl | 'E' :: tl =>
          let expStr := String.ofList tl
          let expVal :=
            match expStr.toInt? with
            | some i => i
            | none => 999999 -- forces non-finite overflow below
          (acc.reverse, expVal)
        | ch :: tl => go (ch :: acc) tl
      go [] cs
    let (mantChars, explicitExp) := splitExp rest0
    if explicitExp > 309 then
      .ok (if neg then -Float.inf else Float.inf)
    else if explicitExp < -350 then
      .ok (if neg then -0.0 else 0.0)
    else
      let rec accumulate (cs : List Char) (seenDot : Bool) (mant : Float) (sig : Nat)
          (fracDigits : Int) (intExtra : Int) : Bool × Float × Int :=
        match cs with
        | [] => (true, mant, intExtra - fracDigits)
        | '.' :: tl =>
          if seenDot then (false, 0.0, 0)
          else accumulate tl true mant sig fracDigits intExtra
        | ch :: tl =>
          if ch >= '0' && ch <= '9' then
            let d := Float.ofNat (ch.toNat - '0'.toNat)
            if sig < 18 then
              accumulate tl seenDot (mant * 10.0 + d) (sig + 1)
                (if seenDot then fracDigits + 1 else fracDigits) intExtra
            else
              accumulate tl seenDot mant sig fracDigits
                (if seenDot then intExtra else intExtra + 1)
          else (false, 0.0, 0)
      let (ok, mant, adjExp) := accumulate mantChars false 0.0 0 0 0
      if !ok then .error s!"invalid float literal: '{s}'"
      else
        let totalExp := explicitExp + adjExp
        if totalExp > 308 then
          .ok (if neg then -Float.inf else Float.inf)
        else if totalExp < -324 then
          .ok (if neg then -0.0 else 0.0)
        else
          let scaled :=
            if totalExp >= 0 then
              mant * Float.pow 10.0 (Float.ofNat totalExp.toNat)
            else
              mant / Float.pow 10.0 (Float.ofNat (-totalExp).toNat)
          .ok (if neg then -scaled else scaled)

/-! ## Typed Accessor Helpers -/

def field? (j : Json) (key : String) : Option Json :=
  match j with
  | .obj fields =>
    fields.findSome? fun (k, v) => if k == key then some v else none
  | _ => none

def getField (label : String) (j : Json) (key : String) : Except String Json :=
  match field? j key with
  | some v => .ok v
  | none => .error s!"missing field '{key}' in {label}"

def asStr (label : String) : Json → Except String String
  | .str s => .ok s
  | _ => .error s!"expected string for {label}"

def asBool (label : String) : Json → Except String Bool
  | .bool b => .ok b
  | _ => .error s!"expected boolean for {label}"

def asArr (label : String) : Json → Except String (Array Json)
  | .arr xs => .ok xs
  | _ => .error s!"expected array for {label}"

def asObj (label : String) : Json → Except String Json
  | .obj fs => .ok (.obj fs)
  | _ => .error s!"expected object for {label}"

def asNat (label : String) : Json → Except String Nat
  | .num raw =>
    match raw.toNat? with
    | some n => .ok n
    | none => .error s!"expected exact Nat for {label}, got '{raw}'"
  | _ => .error s!"expected integer for {label}"

def asOptNat (label : String) : Json → Except String (Option Nat)
  | .null => .ok none
  | other => (asNat label other).map some

def asInt (label : String) : Json → Except String Int
  | .num raw =>
    match raw.toInt? with
    | some i => .ok i
    | none => .error s!"expected exact Int for {label}, got '{raw}'"
  | _ => .error s!"expected integer for {label}"

/-- Extract a `Float` value. Note: returns `Float.nan` on string tokens `"NaN"` / `"Infinity"`
    so the certifier can report `[NON_FINITE_VALUE]` at exit 1 instead of crashing at exit 2. -/
def asFloatForGate (label : String) : Json → Except String Float
  | .num raw => parseFloatRaw raw
  | .str s =>
    let t := s.trimAscii.toString
    if t == "NaN" || t == "nan" then .ok (0.0 / 0.0)
    else if t == "Infinity" || t == "Inf" || t == "+Infinity" then .ok Float.inf
    else if t == "-Infinity" || t == "-Inf" then .ok (-Float.inf)
    else .error s!"expected number for {label}, got string '{s}'"
  | _ => .error s!"expected number for {label}"

end PCNetworkAtlas.JsonLite
