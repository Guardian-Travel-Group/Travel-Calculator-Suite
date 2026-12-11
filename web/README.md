# Travel Calculator Suite — web build

A browser-based version of the Travel Calculator Suite for modern desktop and
mobile browsers. It contains all three calculators with **math ported directly
from the HTA**, not rewritten.

The Windows HTA remains the Windows fallback. It received one approved change in
this branch — a bounded payment/package count, applied identically to both
builds — and is otherwise unaltered. See "Bounded counts" below.

---

## Running it

It is a static site. No server, no build step, no dependencies.

**Locally:** open `web/Webapp.html` in a browser (double-click it).

**Hosted:** serve the `web/` directory. `index.html` is a small redirect to
`Webapp.html`, so the root URL loads the app on any static host (Wix, Netlify,
S3, IIS, an internal share) rather than showing a directory listing. It uses a
meta refresh plus a plain link, so it works with JavaScript disabled.

**Served (recommended for staff):** publish the contents of `web/` to any static
host — SharePoint, IIS, nginx, S3, Netlify, GitHub Pages, a file share. Nothing
needs to run server-side.

```
python3 -m http.server 8080    # from inside web/, for a quick local check
```

---

## Files

```
web/
  Webapp.html             THE APP — markup, two tab panels, Instructions
  index.html              redirect stub so hosted root URLs still work
  assets/css/styles.css   design tokens, responsive layout, light/dark themes
  assets/js/calc.js       PORTED CALCULATION CORE — pure, no DOM
  assets/js/app.js        UI layer only: reads inputs, renders results
  tests/
    hta-sandbox.js        loads the real HTA's <script> into a stubbed DOM
    legacy-render.js      re-renders the port's output as the HTA's HTML
    parity.test.js        730 assertions: port vs. live HTA code
    build-parity.test.js  19 checks: the two builds' USER-VISIBLE STRINGS
    mini-dom.js           a DOM small enough to run app.js in Node
    render-cards.js       renders both builds for the dynamic comparisons
    capture-refund-golden.js  regenerates fixtures/refund-golden.json
    fixtures/
      refund-golden.json  93 expectations captured from the HTA at 513f990
    mutate.test.js        injects drift; fails if the suite can't catch it
```

The split matters: **all arithmetic lives in `calc.js`**, which is a pure module
with no DOM access. `app.js` never does math. That keeps `calc.js` readable
side-by-side with the HTA's `<script>` block.

---

## Math parity

`calc.js` mirrors the HTA function-for-function, in the same order, with the
same rounding points. Every ported block carries an `[HTA NNN]` comment giving
the line number in the authoritative artifact so it can be diffed directly.

Authoritative source artifact:

| File | md5 |
| --- | --- |
| `TCS V5` | `01918350b998072ef3c32d60f5e32639` |
| `Travel Calculator Suite.hta` | `01918350b998072ef3c32d60f5e32639` |
| `installer-package/Travel Calculator Suite.hta` | `01918350b998072ef3c32d60f5e32639` |

All three are byte-identical and are the only copies containing the
Complete Refund Calculator tab. (`Travel-Calculator-Suite V3` and
`travel_calculator_suite_updated_v2.hta` are older and lack it — not used.)

Both builds now expose exactly **two** tabs — `Payment Calculator` and
`Complete Refund Calculator` — with identical labels. The HTA's standalone
Refund Calculator tab, its pane, its handlers and its stale panel-height group
were removed so the desktop and web products match.

> **Note:** the HTA was `d9304122b4e2d60772545c129b371a9a` at `a735813`. It
> changed in this branch — and only in this branch — to apply four approved
> changes that have to land in both builds for parity to stay meaningful: the
> bounded-count fix, the money/percentage parsing fix, the deposit upper
> bound, and the Partial tab's Total Package Price field and its
> reconciliation rule. All are described below. No formula or rounding step
> was altered. The Partial tab gains one input and one renamed label
> ("Total Amount Paid on Receipt" is now "Amount Paid", same element id, same
> role in the math); the other message-text changes are existing validation
> messages now being *reached* by inputs that previously parsed silently.

### Verifying parity

```
node web/tests/parity.test.js     # math + UI parity vs the live HTA
node web/tests/mutate.test.js     # proves the suite above actually bites
```

Both exit 0 on success and non-zero on failure, so either can gate a merge.
No `package.json`, no dependencies, no build step — plain `node`.

The suite loads the **real HTA script block** into a stubbed IE-ish DOM, runs
both implementations over the same inputs, and asserts the resulting
error / summary / results HTML is **identical string-for-string** — so a drift
of one cent, one label, or one validation message fails the run.

Current status: **730 passed, 0 failed** (578 scenarios compared against live
HTA code, 93 compared against the captured 513f990 refund golden, + 59 unit
invariants).

A second gate, `build-parity.test.js`, is **19 checks, 0 failed**. It compares
what an OPERATOR READS in each build and is the only gate that can see UI
drift. Output parity cannot: both builds share `calc.js`, so they agree on
arithmetic even while one of them is showing a different tab set, different
labels, or a different heading. That is exactly how the HTA kept shipping a
merged-away Refund tab under a green suite.

It works in two layers, because one is not enough:

- **Static extraction** for text written in markup: tab labels, field labels,
  hint text and placement, panel headings, button text, error sentences.
- **Rendered comparison** for text built at RUNTIME. The per-package card,
  the summary rows and the result lines are assembled in JavaScript
  (`createTextNode` in `app.js`, string concatenation in the HTA), so they
  appear in no markup file and static extraction is structurally blind to
  them. Both builds are therefore RENDERED and their visible text diffed:
  the web build runs its real `app.js` against `mini-dom.js`, the HTA runs
  its real builder in the sandbox.

Rendered comparison covers **both tabs**. The payment tab was added after an
independent review found the refund-tab hole still open one tab over:
`parity.test.js` routes payments through `legacy-render.js`, a harness
*reimplementation*, so the shipping `app.js` payment rendering was never
rendered or compared by any gate. Corrupting a payment line label left parity
at 727/0 and build-parity at 17/0 — both fully green with a visibly broken
label in the shipping build. That mutation is now fault
`payment-label-drift-web` and is DETECTED.

Two **known cosmetic divergences** on the payment tab are allowlisted pending
a decision from Cody, because fixing either is an edit inside the Payment
Calculator and that tab is off limits without his say-so:

| HTA | web build |
|---|---|
| `Deposit:` (colon after every payment label) | `Deposit` |
| `(final adjusted)` | `final adjusted`, rendered as a styled badge |

The allowlist is an **explicit two-entry enumeration**, not a pattern. A third
divergence, a reworded label, a missing line, a changed amount or a reordered
row all still fail, and a dedicated check asserts exactly that — so the
allowlist cannot quietly widen. Fault `payment-allowlist-widened` mutates it
into a catch-all and is DETECTED. When Cody rules on the two entries, delete
them and the check tightens with no other edit.

That second layer exists because the first one reported green while the two
builds disagreed on both checkbox labels and on the entire shape of the
summary. Enumerating more literals would only have moved the blind spot to
the next string nobody listed.


Coverage includes the three gates called out for review:

- **Final-payment cent adjustment** — 22 indivisible balances × both
  deposit-match modes, plus payment counts 1–60, plus the `n=1` +
  "Payment 1 matches deposit" case where the remaining schedule is empty.
- **Refund formula** — `Amount Paid - (TPP + 20% of Package Cost)`, with the
  zero floor probed at exactly zero and ±1 cent.
- **Partial-refund allocation** — TPP paid first, remainder proportional to
  package price; the TPP-shortfall branch probed at exactly total TPP and
  ±1 cent; zero-price packages; the trip-value overpay guard at +1 cent.

…and the bounded-count behaviour described below: the cap boundary (119 / 120 /
121), the clamp write-back on **both success and error paths**, `Infinity`,
`-Infinity`, `NaN`, `1e500`, and huge finite values (`999999999`,
`2147483647`).

### Mutation testing (a gate, not a note)

A green parity suite does not by itself prove anything: a suite that asserts
nothing useful is also green. The drift-detection property is the whole premise
of this port, so it is enforced by a committed executor rather than described
in prose:

    node web/tests/mutate.test.js              # all faults
    node web/tests/mutate.test.js --verbose    # plus each suite's output
    node web/tests/mutate.test.js --markdown   # regenerate the table below

It injects each known class of drift in turn, runs the appropriate gate against
the live HTA, and **exits non-zero if any fault goes undetected**. Most faults
are judged by `parity.test.js`. Faults that change only user-visible TEXT in
one build are judged by `build-parity.test.js` instead, because output parity
is blind to them by construction - the `reword a field label in the HTA only`
row exists specifically to prove that gate bites.

**On the fault count.** It is **39**, and it was 39 before this round too, but
the composition changed and the earlier number was partly inflated. Two faults
were removed as EQUIVALENT MUTANTS - different source edits that cannot
produce different outcomes, so they tested nothing the surviving faults did
not already cover:

- `tpp-sum-uses-typed-count` duplicated `tpp-sum-ignores-eligibility`. Both
  mutate the same line; `prices.length` and `count` differ only in a state the
  count/rows guard rejects before that line runs. Measured, not argued: both
  variants produced the identical five-failure set, scenario names included.
- `count-rows-allows-greater` narrowed the guard to `prices.length > count`,
  but the engine scans `for (i = 1; i <= count; i++)`, so entries beyond the
  typed count are never read and `prices.length` cannot exceed `count`. The
  two predicates are identical in every reachable state. Verified by
  instrumenting the guard across the suite (148 calls: 139 with rows == count,
  9 with rows < count, **0** with rows > count) and by rendering both builds
  with 3 priced rows under a count of 2 - each reads exactly 2.

Rather than invent scenarios to make a dead branch bite, the truncation
contract is now asserted directly in `parity.test.js`, including its
user-visible consequence: a priced row beyond the typed count is silently
discarded, and a total covering it fails reconciliation. Two payment faults
replaced the removed pair, so the headline is unchanged by coincidence, not by
padding. The table below is generated
by `--markdown`; regenerate it rather than editing by hand.

| Injected fault | Failures |
| --- | --- |
| refund rate `0.20` -> `0.21` | 124 |
| schedule `Math.round` -> `Math.floor` | 64 |
| port payment cap `120` -> `121` (HTA left at 120) | 60 |
| port package cap `50` -> `49` (HTA left at 50) | 25 |
| remove the port's non-finite payment guard | 1 |
| **HTA** payment cap `120` -> `130` (port left at 120) | 60 |
| stop reporting the payment clamp on error returns | 43 |
| stop reporting the package clamp on error returns | 26 |
| harness ignores the clamp on error paths (hides the bug) | 42 |
| report a clamp on a *pre*-clamp rejection | 58 |
| revert money parsing to `parseFloat` (comma defect) | 29 |
| revert refund money parsing to `parseFloat` | 17 |
| revert percentage parsing to `parseFloat` | 5 |
| loosen parseMoney to accept 3 decimals | 24 |
| remove the deposit upper bound entirely | 21 |
| remove the deposit upper bound (dollar mode) | 29 |
| bound the deposit at full price even when Payment 1 mirrors it | 18 |
| reject a deposit EQUAL to the limit (`>=` instead of `>`) | 9 |
| drop the Total Package Price reconciliation check entirely | 12 |
| reconcile against `tripValue` instead of `totalPackagePrice` | 127 |
| make the reconciliation error `failEarly`, losing the clamp write-back | 4 |
| sum TPP over every package, ignoring the per-package hadTpp toggle | 5 |
| restore `tppEach * count`, the phantom-TPP multiplication from af33718 | 5 |
| drop the hadTpp eligibility gate so refunds leak onto non-TPP packages | 6 |
| default a missing hadTpp to false instead of true | 73 |
| read the non-refundable rate from input again instead of fixed policy | 13 |
| change the fixed non-refundable rate from 20% to 25% | 124 |
| suppress the big total for a single selected package | 52 |
| require Total Package Price even with a single package (UI-only derive) | 9 |
| derive the total whenever it is blank, not only for a single package | 29 |
| reword a runtime-built card label in the HTA only | 1 |
| reword a runtime-built result label in the web build only | 1 |
| drop the implied-true rule so one package silently refunds $0.00 | 5 |
| move the single-package price out of Receipt details in the web build only | 2 |
| derive the single-package total from the wrong price row | 8 |
| reword a field label in the HTA only (build-parity must catch it) | 1 |
| drop the Number of Packages vs priced rows check entirely | 9 |
| only reject when the count is SMALLER than the rows | 9 |
| make the count/rows error `failEarly`, losing the clamp write-back | 5 |

Two rows matter especially. The **HTA** cap row is the single most valuable
assertion in the project: drift introduced on the *HTA* side, with the port
left alone, must also fail — that is what keeps two copies of the same math in
lockstep. The *"harness ignores the clamp on error paths"* row is a past
blocker's own signature: before it was fixed the suite could not see that bug,
and now hiding it in the test fails the run.

**One fault was written and then removed, deliberately.** A *"compare the
reconciliation in floats instead of cents"* mutant was added and proved to be
an **equivalent mutant** — a change that cannot alter observable behaviour, so
no test could ever kill it. Both sides of that comparison are already
normalised to two decimals before it runs (the left by `roundMoney`, the right
by `parseMoney`, which rejects a third decimal), and IEEE-754 division is
correctly rounded, so `k/100` is the identical double a 2dp literal parses to.
Verified across all 2,000,001 cent values to $20,000.00, 400,000 random
multi-row sums up to 1e8, and the 2^53 boundary: zero divergences. Keeping it
would have left the gate permanently red for no defect. The cents comparison
remains the correct code — it stays robust if the rounding above ever moves.

**Watch the thin margin.** The *"remove the port's non-finite payment guard"*
row now fails on a single scenario. Unifying the parsers is what narrowed it:
`parseMoney` rejects `"Infinity"` and `"1e500"` before they can reach the
finite guards, so the only input still exercising them is a 400-digit run of
`9`s, which is valid money syntax and still overflows to `Infinity`. Those
digit-overflow scenarios are the reason the guard is still covered at all — the
mutation gate caught this going `UNDETECTED` and the scenarios were added in
response. Do not delete them.

Safety properties, each verified rather than assumed:

- The real working tree is **never** modified. Each fault is applied to a copy
  in a temp directory outside the repo, and the suite runs with its cwd set
  there, so even a core dump lands outside the repo.
- Source hashes are checked before and after the whole run; a mismatch is an
  integrity failure and exits non-zero.
- `SIGKILL` mid-run leaves the repo byte-identical, because nothing in the
  executor ever writes inside it.
- A fault whose search string stops matching (because the code moved) is
  reported `STALE` and **fails**, rather than quietly counting as "detected".
  An unmatched pattern is not evidence.
- Verified with a negative control: a deliberately unobservable no-op mutation
  is correctly reported `UNDETECTED` with exit 1, so the executor cannot
  rubber-stamp a fault the suite genuinely cannot see.
- Deterministic: 10 consecutive runs produce identical per-fault counts.

Building the executor surfaced a reporting bug in `parity.test.js` worth
knowing about. It ended with `process.exit()`, which discards queued stdout
writes when stdout is a pipe. A broad fault produced ~400KB of failure detail,
so under a parent process that captures output the `FAILED:` summary line was
sometimes lost — making a genuinely-detected fault look like a crash. Fixed by
setting `process.exitCode` instead of calling `process.exit()`, and by bounding
the failure report (25 scenarios, 300 chars per value). Exit codes are
unchanged, so this only affects whether the report survives being piped.

---

## Bounded counts (payment count cap)

User-supplied counts drive loops and array allocation, and were previously
unbounded in **both** builds. `999999999` payments exhausted memory and crashed
the process (leaving ~1.2GB core dumps); a non-finite count risked an endless
loop and a hung tab.

Both builds now enforce the same rules:

| Constant | Value | Rationale |
| --- | --- | --- |
| `MAX_PAYMENTS` | 120 | 10 years of monthly payments, far beyond any real travel package |
| `MAX_PACKAGES` | 50 | the pre-existing package ceiling, now also enforced in the calculation |

- **Over-large counts clamp silently**, following the precedent the Partial
  Package Refunds tab already set for package count.
- **Non-finite values are rejected explicitly** with the existing error
  message. `isNaN` alone does *not* catch `Infinity`; `isFiniteNumber()` does.
  This mattered for the money fields too, where `parseFloat("Infinity")`
  returns a real `Infinity` and previously rendered `$Infinity` / `$NaN`.
- `buildFinalAdjustedSchedule()` carries its own defensive bound, because it is
  a public entry point called directly by tests.
- The 50-package clamp is now enforced **inside the calculation**, not only in
  the input builder. The allocation loop runs `count` times regardless of how
  many price rows exist, so a pasted count of 50,000,000 previously stalled the
  HTA for ~26 seconds with just two rows on screen.

### Clamp write-back is visible in both builds

The HTA writes the capped value back into the input field, so staff see the
count change. The web build does the same: `calc.js` stays pure and reports the
clamp via `clampedPaymentCount` / `clampedPackageCount`, and `app.js` performs
the DOM write.

**Ordering matters, because the clamp precedes later validation.** The HTA
clamps and writes the field *before* it validates the deposit (payments tab) or
the amounts, percentage and prices (partial tab). So an over-cap count combined
with some *other* invalid field still leaves the corrected count on screen. To
match this, `calc.js` reports the clamp on **error returns as well as success**,
and `app.js` writes the field **before** its `if (!res.ok) return` guard.

The exact validation order is load-bearing and is mirrored in both builds:

    calculatePayments:       isNaN -> non-finite -> price<0 -> count<1
                             -> CLAMP -> deposit validation
    calculatePartialRefund:  isNaN -> non-finite -> CLAMP -> negatives
                             -> pct>100 -> per-package prices -> overpay

One consequence worth knowing: a *negative package price* is rejected **before**
the clamp runs, so an over-cap count stays as typed in that case. That is the
HTA's behaviour and the port reproduces it, including the asymmetry. Returns
before the clamp point report `null`; returns at or after it carry the clamped
value.

What the user sees when a count is clamped **and** another field is invalid:
the clamped count in the field, the error message beneath it, and no results.
When the count is clamped and everything else is valid: the clamped count and
the results. `calculatePartialRefund` does not rebuild the package rows — that
is the count field's own `updatePartialPackageInputs` handler, which clamps
there too — so results are never suppressed on the clamped-but-valid path.

The parity suite compares the resulting **field value** in addition to the
rendered HTML, on **error paths as well as success paths**. An earlier revision
only exercised the write-back where it already worked, which is how an
error-path divergence shipped; the regression scenarios in sections 1c and 3c
close that gap.

---

## Money and percentage parsing

The HTA originally read the Payment and Refund tabs with bare `parseFloat`.
`parseFloat("4,250")` is `4`, so a `4,250` package price silently produced a
schedule built on **four dollars**, with no error shown. `3,000` in the refund
calculator produced a `$0.00` refund. `$4,250.00` was rejected outright. The
Partial Refunds tab was already correct, which is why the same typing produced
different answers on different tabs.

Parsing is now uniform **by field type**, applied identically in the HTA and in
`calc.js`:

| Field type | Parser | Accepts | Rejects |
|---|---|---|---|
| money | `parseMoney` | `2500`, `2500.50`, `2,500`, `$2,500.00` | `2500.555`, `12abc`, `1e3`, `+2500`, `.`, `-`, `$`, empty |
| percentage | `parsePercent` | `20`, `33.333`, `0`, `100` | `150abc`, `20%`, `1,0`, `1e2`, empty |
| counts | `parseInt` | unchanged | unchanged |

**Judgement call 1 — money is capped at 2 decimals, not rounded.**
`parseMoney` rejects a third decimal rather than rounding it. A dollar figure
with three decimals is a typo or a paste from a different system, and silently
turning `2500.555` into `2500.56` hides it inside a payment schedule the
customer then gets billed against. An explicit error costs one correction; a
silent round can be wrong by a cent on every line and still look plausible.
Rounding remains available in `roundMoney` for computed values — this rule is
only about what a human may *type*.

**Judgement call 2 — percentages get their own parser, not `parseMoney`.**
A percentage has no `$` and no thousands separator, and `33.333%` is a
legitimate value, so `parseMoney`'s 2-decimal cap is wrong for it. But
`parseFloat("150abc")` returning `150` is the same silent-garbage class of bug.
`parsePercent` therefore allows unlimited decimals while still rejecting junk,
trailing symbols and exponent notation. Both percentage fields (deposit
percentage, non-refundable percentage) use it.

### Behaviour changes beyond the comma cases

Measured by diffing 180 inputs across every money and percentage field against
the previous build: 125 identical, 55 changed. All 55 are intended, but three
classes go beyond "commas now work" and a reviewer should know about them:

- `+2500` — a leading `+` is now rejected (was `2500`).
- `0.001` — more than 2 decimals is now rejected (was `0`, silently).
- `1e3` — exponent notation is now rejected (was `1000`).

Each was previously accepted *by accident* on two of three tabs and already
rejected on the third. None are plausible staff entry for a dollar figure, and
every one of them previously produced a silently wrong number rather than a
visible error.

---

## Deposit upper bound

Every validation in `getDepositAmount` used to be a **lower** bound — `isNaN`,
`isFiniteNumber`, `< 0` — and nothing compared the deposit against the package
price. A $5,000 deposit on a $1,000 package was accepted and produced a
**-$9,000 balance with negative scheduled payments**. 150% did the same thing
in percentage mode.

There is now one upper bound, inside `getDepositAmount`, applied to the
**computed dollar amount** in both branches — so an over-large percentage is
caught by the same rule rather than needing a separate `pct > 100` check.

**The limit is not the same on both paths**, and this is the part worth
understanding before changing anything:

| Payment 1 matches deposit | Limit | Why |
|---|---|---|
| No | deposit ≤ price | balance is `price - deposit` |
| Yes | deposit ≤ price / 2 | balance is `price - deposit - deposit` |

When Payment 1 mirrors the deposit, the schedule subtracts the deposit **twice**
(`[HTA 518]`). So bounding the deposit at the package price is *not* sufficient
on that path: a 60% deposit is a perfectly reasonable deposit that nonetheless
overdraws the balance once Payment 1 repeats it. That is why the bound reads
`firstMatchesDeposit ? packagePrice / 2 : packagePrice`.

The double-subtraction arithmetic itself was **left alone deliberately** —
changing it would move every existing schedule. The over-large case is an
explicit error instead.

**Equal to the limit is legal** (`>`, not `>=`). Paying in full up front is
real: it leaves a zero balance and a schedule of `$0.00` lines, not a negative
one. Likewise a deposit of exactly half the price with Payment 1 matching is
legal and lands on zero. Both are covered by scenarios.

Messages name the specific mistake rather than the rule:

- `Deposit cannot be more than the package price. Check for an extra zero, or
  switch to a deposit percentage.`
- `Deposit works out to more than the package price. Check the percentage for
  an extra digit.`
- `Deposit cannot be more than half the package price when Payment 1 matches
  the deposit. Lower the deposit, or set Payment 1 matches deposit to No.`

The bound sits **after** the count clamp, like every other deposit error, so an
over-cap count still corrects to 120 on screen even when the deposit is also
wrong.

### Behaviour change

Measured across 336 deposit combinations (4 prices × 2 Payment-1 modes ×
2 counts × 21 deposit values) against the previous build: 186 identical, 150
changed. **All 150 are a negative schedule becoming an error.** Zero
previously-valid non-negative schedules changed — verified explicitly, because
that was the risk worth checking.

---

## Partial Package Refunds: Total Package Price

The tab takes two distinct figures, because a booking is not always paid in
full:

- **Total Package Price** — what the trip costs in total, from the receipt.
- **Amount Paid** — what the participant has actually handed over so far,
  often less. Partial payment is the normal case and is unconstrained by the
  new field; Amount Paid may be below, equal to, or above the Total Package
  Price, still bounded only by the existing total-trip-value check.

The individual package price rows must add up to the typed Total Package
Price, or the calculator errors and renders nothing:

    Package prices add up to $6000.00 but Total Package Price is $6000.01.
    Check the individual package prices, including any left blank.

Three implementation points that are easy to get wrong:

1. **Compared in integer cents**, never float `===`.
2. **Compared against `totalPackagePrice`**, the same variable the allocation
   uses, so the check and the math can never disagree.
3. **The typed total does not enter the arithmetic.** Allocation stays driven
   by the rows. Since the two must match to pass validation the result is
   identical either way, and leaving the rows authoritative means the existing
   allocation code and its parity assertions are untouched.

The scan loop skips absent rows, so a blank row short-changes the sum and
lands on the same error — hence the wording naming blank rows explicitly.

This is a `failAfterClamp` return: an over-cap package count is still written
back to the field on this error path, per the clamp-reporting contract.

A blank Total Package Price is caught by the existing "please complete..."
early check, which reports no clamp.

---

## Partial Package Refunds: package count must match the priced rows

**This fixed a silent under-refund.** `Total TPP` is `TPP × Number of
Packages`, but the price scan loop skips rows that do not exist
(`if (!priceInput) continue;`). A Number of Packages larger than the rendered
rows therefore billed TPP for **phantom packages that no row reconciles
against**, inflating the non-refundable base and cutting the refund, with no
error shown and a result that looked entirely normal.

Worked example, measured against the calculation module:

| Number of Packages | 3 priced rows totalling $6000, TPP $481, paid $7000 |
| --- | --- |
| `3` (truthful) | Total TPP $1443, trip value $7443, **refund $4357.00** |
| `5` (desynced) | Total TPP $2405, trip value $8405, **refund $3395.00** |

A **$962 under-refund** (2 phantom packages × $481), and the old build
rendered it without complaint. The Total Package Price reconciliation does not
catch this: the rows still add up to the typed total, because the phantom
packages contribute no price, only TPP.

Both builds now require the count and the priced rows to agree:

    Number of Packages is 5 but 3 package price rows are shown.
    Re-enter the Number of Packages so the rows match.

Notes:

- Placed **after** the Total Package Price reconciliation, so that error keeps
  precedence and its existing contract tests are unchanged.
- A `failAfterClamp` return, like its neighbours: an over-cap count is still
  written back to the field on this error path.
- Normally unreachable by typing, because the count field's input handler
  re-renders the rows. It is reached by pasting, autofill, a restored form, or
  any path that sets the value without firing `input`, and by the clamp, where
  a count above `MAX_PACKAGES` is lowered to 50 while the rows stay as they were.

---

## Complete Refund Calculator (merged tab)

The standalone **Refund Calculator** tab is gone. Its panel and UI wiring were
removed and the Partial Package Refunds tab was renamed **Complete Refund
Calculator**; the first field, *Number of Packages*, now drives the mode
(`1` behaves like the old single-package refund, `>1` splits across packages).

`computeRefund` is **still exported from `calc.js` on purpose**. The HTA keeps
its own Refund tab, and the parity suite compares `computeRefund` against it —
deleting the function would destroy working coverage. Removing the tab was a
**UI change, not a math change**.

### TPP is purchased per package

Each package card carries two **independent** checkboxes:

| Toggle | Meaning |
| --- | --- |
| Include in refund | should this package appear in the receipting |
| Has TPP | was this package sold with TPP |

```
totalTpp  = tppEach * (number of packages with hadTpp)   // not tppEach * count
tripValue = totalPackagePrice + totalTpp
```

**TPP eligibility dominates.** A package without TPP is not refundable at all:
its refund is `0.00` *even if "Include in refund" is ticked*. It still appears
on the receipt, priced, for tracking and the math record — Cody was explicit
that the checkboxes drive receipting, so non-TPP packages must stay visible and
"Include in refund" is **not** greyed out.

`hadTpp` defaults to **true**, so an entry that omits the field behaves exactly
as before.

Two consequences, both deliberate and both asserted:

1. **The trip-value ceiling tightens.** `tripValue` now depends on the TPP
   count, so the same booking with fewer TPPs has a lower "Amount Paid cannot be
   greater than the total trip value" limit.
2. **The phantom-TPP guard from `af33718` is re-derived, not weakened.** That
   guard exists because `tppEach * count` billed TPP for rows that were never
   rendered (the silent $962 under-refund). The sum is now driven by the rows
   that exist, and the count-vs-rows check still rejects the original defect.
   Both are covered by mutation faults.

### Amount Paid includes TPP

The two money fields mean different things, and conflating them produces a
refund that looks entirely plausible but is wrong:

| Field | Meaning | Hint shown |
| --- | --- | --- |
| Total Package Price | what the packages cost | *Does not include TPP.* |
| Amount Paid | everything the customer handed over | *Total received, including TPP.* |

This is not hypothetical. The first specification of this feature was written
from the assumption that Amount Paid was the package-only figure, which made
three worked examples contradict each other. The hints exist to stop an
operator repeating that under time pressure. Same failure family as the comma
and deposit defects: **a confident wrong answer instead of an error.**

With exactly one package the Total Package Price field is **hidden and derived**
from the single package price, because it can only ever equal that price.

**The derive lives in `calc.js`, not in a UI layer.** The first version of this
feature put it in `app.js` only: the web app hid the field and quietly filled it
in, while the HTA still displayed it and still refused to calculate until the
operator typed it — asking them to match a number against itself, which is the
exact thing the change was meant to remove. Two builds with **different
required inputs**.

Parity could not see it. Parity compares calculation *output*, and both engines
agreed perfectly once the value was supplied; the divergence was in *which
inputs the UI collects*, which is below what that suite observes. The lesson is
the same one the comma and deposit defects taught: **a rule that decides
whether input is required belongs in the shared engine**, where both builds are
forced to obey it and where a parity scenario driving a blank field will catch
any drift.

Three parity scenarios now drive a blank total through **both** engines, and
three mutation faults guard it: reverting to the UI-only version, deriving for
every count instead of just one (which would silently skip reconciliation on
multi-package receipts), and deriving from the wrong price row. A supplied
total is still parsed, validated and reconciled exactly as before, so passing
it is never silently ignored.

Switching 3 -> 1 -> 3 **restores the typed total** rather than stranding a
blank: `syncSinglePackageMode` stashes the operator's value before hiding the
field and puts it back when the field returns. The single-package Package
Price field is stashed the same way across 1 -> 3 -> 1. Reset clears both
stashes, so Clear never resurrects an old figure. Both builds implement this
identically.

### The single-package layout

With ONE package the per-package card is not rendered at all. The price
appears as a normal field in **Receipt details**, in the slot where Total
Package Price sits for multi-package, and **both** checkboxes disappear with
the card.

That creates a trap worth stating plainly: the DOM default for an absent
checkbox is `false`, and `Include this package in refund` defaults to
unchecked. Hiding the card without further thought would make single-package
refunds silently return **$0.00** - a worse defect than the layout problem
being fixed.

So both toggles are **implied true** when the count is 1, by one shared rule:

```js
TCSCalc.impliedSinglePackageToggles(count)
  // -> { selected: true, hadTpp: true } when count === 1, else null
```

- `selected: true` because an unticked lone package refunds $0.00, which is
  not an outcome anyone would ask for
- `hadTpp: true` because a lone package without TPP is not refundable at all,
  so the toggle has nothing to decide

The rule applies only to controls that are **absent**. A caller that supplies
`hadTpp: false` is still obeyed and still gets $0.00, so
`computePartialRefund`'s API semantics are unchanged - there is a unit
asserting exactly that. Both builds read their inputs the same way: use the
checkbox if it exists, otherwise fall back to the implied value.

Four parity scenarios drive this layout through both builds with no checkboxes
present (`singlePackageLayout: true`), which is the only way the implied rule
is actually exercised, and two mutation faults guard it.

---

## Build parity: the two builds must read the same

`parity.test.js` compares what the two builds **calculate**. It cannot see what
they **say**. Both consume the same `calc.js`, so they agree perfectly on
arithmetic even when one is showing an entirely different tab set.

That blind spot shipped a real divergence: the HTA kept the standalone Refund
Calculator tab for two commits after the web build merged it away, alongside
different hint wording, different hint placement and a different results
heading - all under a green 720/0 suite.

`build-parity.test.js` closes it. It extracts, from the HTA and the web markup
plus `app.js`/`calc.js`, every string an operator reads:

- tab labels, and that neither build still exposes a separate Refund tab
- field labels, and that no orphaned refund-tab field ids survive
- hint text **and its placement** (both builds use a separate hint element, not
  text baked into the `<label>`)
- panel headings, ignoring the heading LEVEL, which is styling
- button text
- error sentences, gathered from `calc.js` **and** `app.js`, because messages
  like `Number of packages must be at least 1.` are raised while rendering rows
  rather than while calculating

Two lists make the comparison honest rather than vacuous, and each entry needs
a reason: `NON_ERROR` holds operator text that is not an error (compared by the
label and hint checks instead), and `UNPAIRED` holds strings whose counterpart
genuinely no longer exists - currently just `computeRefund`'s validation
message, since that engine function outlived its HTA tab.

Verified to bite: rewording a single hint in the HTA alone turns the gate red,
and the `reword a field label in the HTA only` mutation fault is detected by it
while leaving output parity completely green.

---

## The captured refund golden

Spec item 1 deleted the HTA's `calculateRefund` along with its tab. The 93
parity scenarios that drove it would have had nothing left to compare against.

They were **not** deleted. Before removing the function, its real output for
all 93 scenarios was captured from the HTA at `513f990` into
`tests/fixtures/refund-golden.json`, and those scenarios still assert against
it. `computeRefund` remains live, exported engine code.

Two things made this safe to do rather than a way of pretending to have
coverage:

1. Before deleting, 600 input combinations were run through both the old
   refund path and the surviving partial path. 392 produced a result on both,
   and they **agreed on every one** - the deleted code was a proven duplicate,
   not a second opinion.
2. The fixture was checked for bite: mutating the refund rate to `0.21` takes
   the suite from 117 failures to **120**, so the golden scenarios genuinely
   fail when the engine drifts.

Regenerate with `node web/tests/capture-refund-golden.js <path-to-hta>` - but
only against a build that still HAS the function, which now means a historical
checkout. The suite reports these separately from live-HTA scenarios so the
headline count never overstates what is actually being compared.

### The 20% rate is fixed policy

The editable *Non-Refundable Percentage Per Package* input is gone.
`REFUND_NONREFUNDABLE_RATE` (0.20) is now the single source for both the
single-package and per-package paths, in both builds, and a `nonRefundPercent`
supplied by a caller is **ignored**. The rate is still reported as **output**
(a summary line and the per-package breakdown), just not as an input.

### Presentation

- The Summary card moved **below** the results and is grouped into *Inputs*,
  *Non-Refundable* and *Result*. Grouping is presentational only — no computed
  value changed.
- The big **Total Refund Due** now shows for a single selected package too.
- The stray scrollbar was two separate rules: `.formula` and `.pkg-result__math`
  (which also forced `white-space: nowrap`) now wrap instead of scrolling, and
  `.tablist` had `overflow-y` implicitly set to `auto` by its `overflow-x`,
  which put a **vertical** scrollbar beside the tabs. Horizontal scrolling on
  narrow screens is preserved.

---

## Known legacy behaviours (deliberately preserved)

These are quirks of the HTA. They are reproduced exactly, because changing one
would change the number a staff member reads out to a customer. **Do not "fix"
them without a business decision.**

1. ~~**Package count vs. rows.**~~ **FIXED: this was a money defect, not a
   quirk.** It previously read: *"If the count exceeds the number of price
   rows, the HTA skips the missing ones. Note `Total TPP` is still `TPP ×
   count`, so a mismatch shifts the allocation exactly as it did before."*
   That shift is a **silent under-refund**, so it was not safe to preserve.
   See "Package count must match the priced rows" above.

2. **`Total Package Price` rounding.** The running total accumulates unrounded
   prices and is rounded once at the end, while each displayed package price is
   rounded individually. Preserved.

3. **Refund tab timestamp** is local machine time, as before.

4. **Thousands grouping is not validated.** `parseMoney` strips every comma
   before validating, so `"1,0,0"` parses as `100` rather than erroring. This
   was already live on the Partial Refunds tab before parsing was unified;
   unifying spread it to the other two tabs rather than introducing it.
   Tightening it is a separate decision about what staff may type.

---

## What changed (presentation only)

- Modern responsive layout; CSS Grid two-column above 900px, one column below.
  Replaces the HTA's JS-driven `width <= 760` panel sizing, which existed to
  work around IE9 and is unnecessary in a real browser.
- Proper WAI-ARIA tabs: `role="tablist"`, roving `tabindex`, Arrow/Home/End
  keys, skip link, visible focus rings, `aria-live` result regions.
- Dark mode preserved; now follows the OS by default and remembers an explicit
  choice (`localStorage`). The selected tab is also remembered.
- Inline `onclick`/`onkeyup` attributes replaced with real event listeners.
- Results are built as DOM nodes rather than HTML strings — no `innerHTML` on
  user input, so malformed entries cannot inject markup.
- Instructions panels kept verbatim, restyled as numbered steps in a collapsible
  panel (open by default).
- Money inputs get `inputmode="decimal"` so mobile shows a numeric keypad.
- Print stylesheet included, so a refund breakdown can be printed or saved to
  PDF for a file note.

No formula, rounding step, or message text was changed. The only behavioural
change is the bounded count described above, which is applied identically to the
HTA and the web build.