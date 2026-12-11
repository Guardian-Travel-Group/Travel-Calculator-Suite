#!/usr/bin/env node
/*!
 * mutate.test.js - mutation executor for the parity suite.
 *
 * WHY THIS EXISTS
 * ---------------
 * The whole premise of this port is that two copies of the same math stay in
 * lockstep because a divergence mechanically FAILS a run. A green parity suite
 * on its own does not prove that: a suite that asserts nothing useful is also
 * green. So each known class of drift is injected deliberately and the suite
 * must catch it.
 *
 * The most valuable assertion in the project is fault 6 - changing the cap in
 * the HTA alone, leaving the port untouched. If that does not fail, the two
 * builds can drift apart silently and the port's guarantee is void.
 *
 * SAFETY
 * ------
 * The real working tree is NEVER modified. For each fault this script copies
 * the files the suite needs into a fresh temp directory OUTSIDE the repo,
 * mutates the copy, and runs the suite there with cwd set to that directory,
 * so even a core dump lands outside the repo. The originals are opened
 * read-only; there is no code path here that writes into the repo, so an
 * aborted or killed run cannot leave a mutated file behind. The script
 * verifies the originals' hashes before and after the whole run and fails
 * loudly if either changed.
 *
 * USAGE
 *   node web/tests/mutate.test.js            # run all faults
 *   node web/tests/mutate.test.js --verbose  # also print each suite's tail
 *   node web/tests/mutate.test.js --markdown # emit the README table
 *
 * EXIT CODE
 *   0  every fault was detected (>= 1 failing assertion each)
 *   1  at least one fault went UNDETECTED, or a baseline/integrity check failed
 */
'use strict';

var fs = require('fs');
var os = require('os');
var path = require('path');
var crypto = require('crypto');
var child = require('child_process');

var REPO = path.resolve(__dirname, '..', '..');
var VERBOSE = process.argv.indexOf('--verbose') !== -1;
var MARKDOWN = process.argv.indexOf('--markdown') !== -1;

/* Files the suites need, relative to the repo root. The parity suite resolves
   the HTA as ../../TCS V5 from web/tests, so the layout must be preserved.
   build-parity.test.js additionally reads the two markup/UI files and the
   golden fixture is required by parity.test.js. */
var NEEDED = [
  'TCS V5',
  'web/Webapp.html',
  'web/assets/js/calc.js',
  'web/assets/js/app.js',
  'web/tests/parity.test.js',
  'web/tests/build-parity.test.js',
  'web/tests/hta-sandbox.js',
  'web/tests/legacy-render.js',
  'web/tests/mini-dom.js',
  'web/tests/render-cards.js',
  'web/tests/fixtures/refund-golden.json'
];

/* ---------------------------------------------------------------------------
 * The faults. `find` must appear EXACTLY ONCE in the target file, which is
 * asserted before mutating - a search string that silently stops matching
 * would otherwise masquerade as an undetected fault and hide a real
 * regression. `note` explains what drift the fault stands in for.
 * ------------------------------------------------------------------------ */
var FAULTS = [
  {
    id: 'refund-rate',
    label: 'refund rate `0.20` -> `0.21`',
    file: 'web/assets/js/calc.js',
    find: 'var REFUND_NONREFUNDABLE_RATE = 0.20;',
    replace: 'var REFUND_NONREFUNDABLE_RATE = 0.21;',
    note: 'core refund formula drift'
  },
  {
    id: 'schedule-rounding',
    label: 'schedule `Math.round` -> `Math.floor`',
    file: 'web/assets/js/calc.js',
    find: 'var regularCents = paymentCount > 0 ? Math.round(totalCents / paymentCount) : 0;',
    replace: 'var regularCents = paymentCount > 0 ? Math.floor(totalCents / paymentCount) : 0;',
    note: 'one-cent drift in the payment schedule'
  },
  {
    id: 'port-payment-cap',
    label: 'port payment cap `120` -> `121` (HTA left at 120)',
    file: 'web/assets/js/calc.js',
    find: 'var MAX_PAYMENTS = 120;',
    replace: 'var MAX_PAYMENTS = 121;',
    note: 'port-side cap drift'
  },
  {
    id: 'port-package-cap',
    label: 'port package cap `50` -> `49` (HTA left at 50)',
    file: 'web/assets/js/calc.js',
    find: 'var MAX_PACKAGES = 50;',
    replace: 'var MAX_PACKAGES = 49;',
    note: 'port-side package ceiling drift'
  },
  {
    id: 'drop-finite-guard',
    label: "remove the port's non-finite payment guard",
    file: 'web/assets/js/calc.js',
    find: 'if (!isFiniteNumber(packagePrice) || !isFiniteNumber(totalPayments)) {',
    replace: 'if (false) {',
    note: 'Infinity reaching the arithmetic again'
  },
  {
    id: 'hta-payment-cap',
    label: '**HTA** payment cap `120` -> `130` (port left at 120)',
    file: 'TCS V5',
    find: 'var MAX_PAYMENTS = 120;',
    replace: 'var MAX_PAYMENTS = 130;',
    note: 'THE KEY ASSERTION - drift on the HTA side must also fail'
  },
  {
    id: 'payment-clamp-on-error',
    label: 'stop reporting the payment clamp on error returns',
    file: 'web/assets/js/calc.js',
    find: 'return { ok: false, error: message, clampedPaymentCount: clampedPaymentCount };',
    replace: 'return { ok: false, error: message, clampedPaymentCount: null };',
    note: 'reintroduces the round-2 write-back blocker'
  },
  {
    id: 'package-clamp-on-error',
    label: 'stop reporting the package clamp on error returns',
    file: 'web/assets/js/calc.js',
    find: 'return { ok: false, error: message, clampedPackageCount: clampedPackageCount };',
    replace: 'return { ok: false, error: message, clampedPackageCount: null };',
    note: 'reintroduces the round-2 blocker, partial tab'
  },
  {
    id: 'harness-blind-on-error',
    label: 'harness ignores the clamp on error paths (hides the bug)',
    file: 'web/tests/legacy-render.js',
    find: 'var field = clampedField(res.clampedPaymentCount, raw.totalPayments);',
    replace: 'var field = res.ok ? clampedField(res.clampedPaymentCount, raw.totalPayments) : String(raw.totalPayments);',
    note: 'proves the harness gap itself is closed'
  },
  {
    id: 'false-clamp-pre-clamp',
    label: 'report a clamp on a *pre*-clamp rejection',
    file: 'web/assets/js/calc.js',
    find: 'return { ok: false, error: message, clampedPaymentCount: null };',
    replace: 'return { ok: false, error: message, clampedPaymentCount: MAX_PAYMENTS };',
    note: 'over-correcting the write-back must fail too'
  },
  {
    id: 'money-parsefloat-regression',
    label: 'revert money parsing to `parseFloat` (comma defect)',
    file: 'web/assets/js/calc.js',
    find: '    var packagePrice = parseMoney(raw.packagePrice);',
    replace: '    var packagePrice = parseFloat(raw.packagePrice);',
    note: "reintroduces the '4,250' -> 4 silent misparse"
  },
  {
    id: 'refund-parsefloat-regression',
    label: 'revert refund money parsing to `parseFloat`',
    file: 'web/assets/js/calc.js',
    find: '    var totalCost = parseMoney(raw.totalCost);',
    replace: '    var totalCost = parseFloat(raw.totalCost);',
    note: "reintroduces the '3,000' -> $0.00 refund"
  },
  {
    /* RETARGETED: this fault used to mutate the Partial tab's
       `parsePercent(raw.nonRefundPercent)`. That line no longer exists - the
       editable non-refundable percentage was removed and the 20% rate is now
       fixed policy - so the old search string matched 0 times and the fault
       could never run. The RULE it protects (a percentage field must use
       parsePercent, never parseFloat, so '150abc' cannot silently parse to
       150) still applies to the one percentage input left in the product, the
       deposit percentage, so the fault now points there. The fixed 20% rate
       has its own faults: nonrefund-rate-reads-input and
       nonrefund-rate-wrong-value. */
    id: 'percent-parsefloat-regression',
    label: 'revert percentage parsing to `parseFloat`',
    file: 'web/assets/js/calc.js',
    find: '    var depositPercent = parsePercent(raw.depositPercent);',
    replace: '    var depositPercent = parseFloat(raw.depositPercent);',
    note: "reintroduces '150abc' -> 150 silent parse"
  },
  {
    id: 'money-parser-loosened',
    label: 'loosen parseMoney to accept 3 decimals',
    file: 'web/assets/js/calc.js',
    find: 'if (text === "" || !/^-?\\d*(\\.\\d{0,2})?$/.test(text) || text === "." || text === "-" || text === "-.") return NaN;',
    replace: 'if (text === "" || !/^-?\\d*(\\.\\d{0,3})?$/.test(text) || text === "." || text === "-" || text === "-.") return NaN;',
    note: 'the documented 2dp money rule must be enforced'
  },
  {
    id: 'drop-deposit-upper-bound',
    label: 'remove the deposit upper bound entirely',
    file: 'web/assets/js/calc.js',
    find: '      if (percentAmount > maxDeposit) {',
    replace: '      if (false && percentAmount > maxDeposit) {',
    note: 'reintroduces negative schedules from an over-large percentage'
  },
  {
    id: 'drop-deposit-bound-dollar',
    label: 'remove the deposit upper bound (dollar mode)',
    file: 'web/assets/js/calc.js',
    find: '    if (amountDeposit > maxDeposit) {',
    replace: '    if (false && amountDeposit > maxDeposit) {',
    note: "reintroduces the $5,000-on-a-$1,000-package negative schedule"
  },
  {
    id: 'deposit-bound-ignores-first-payment',
    label: 'bound the deposit at full price even when Payment 1 mirrors it',
    file: 'web/assets/js/calc.js',
    find: '    var maxDeposit = firstMatchesDeposit ? packagePrice / 2 : packagePrice;',
    replace: '    var maxDeposit = packagePrice;',
    note: 'the yes-path subtracts the deposit twice, so price/2 is the real limit'
  },
  {
    id: 'deposit-bound-off-by-one',
    label: 'reject a deposit EQUAL to the limit (`>=` instead of `>`)',
    file: 'web/assets/js/calc.js',
    find: '    if (amountDeposit > maxDeposit) {',
    replace: '    if (amountDeposit >= maxDeposit) {',
    note: 'paying in full up front is legal and must stay legal'
  },
  {
    id: 'drop-reconciliation-check',
    label: 'drop the Total Package Price reconciliation check entirely',
    file: 'web/assets/js/calc.js',
    find: '    if (moneyToCents(totalPackagePrice) !== moneyToCents(typedTotalPackagePrice)) {',
    replace: '    if (false) {',
    note: 'package rows that do not add up to the typed total must not calculate'
  },
  {
    /* NOTE: a 'compare in floats instead of cents' fault was written here and
       REMOVED after being proven an EQUIVALENT MUTANT. Both sides of the
       comparison are already normalised to 2dp before it runs - the left by
       roundMoney(), the right by parseMoney(), which rejects a 3rd decimal.
       IEEE-754 division is correctly rounded, so k/100 is the same double a
       2dp literal parses to: verified over all 2,000,001 cent values from
       $0.00 to $20,000.00, 400,000 random multi-row sums up to 1e8, and the
       2^53 boundary - zero divergences. No scenario can separate the two
       comparisons, so the fault could never be detected and would have left
       the gate permanently red. The cents comparison is still the correct
       code: it stays robust if the rounding above ever moves or is removed. */
    id: 'reconciliation-wrong-variable',
    label: 'reconcile against `tripValue` instead of `totalPackagePrice`',
    file: 'web/assets/js/calc.js',
    find: '    if (moneyToCents(totalPackagePrice) !== moneyToCents(typedTotalPackagePrice)) {',
    replace: '    if (moneyToCents(tripValue) !== moneyToCents(typedTotalPackagePrice)) {',
    note: 'the check must use the same variable the allocation uses'
  },
  {
    id: 'reconciliation-fail-early',
    label: 'make the reconciliation error `failEarly`, losing the clamp write-back',
    file: 'web/assets/js/calc.js',
    find: '      return failAfterClamp("Package prices add up to " + formatMoney(totalPackagePrice) +',
    replace: '      return failEarly("Package prices add up to " + formatMoney(totalPackagePrice) +',
    note: 'the package-count clamp must still reach the field on this error path'
  },
  {
    id: 'tpp-sum-ignores-eligibility',
    label: 'sum TPP over every package, ignoring the per-package hadTpp toggle',
    file: 'web/assets/js/calc.js',
    find: '    totalTpp = roundMoney(tppEach * tppPackageCount);',
    replace: '    totalTpp = roundMoney(tppEach * prices.length);',
    note: 'TPP is purchased per package; charging it on every row inflates the trip value'
  },
  /* REMOVED: 'tpp-sum-uses-typed-count' (tppEach * count).
     It was an EQUIVALENT MUTANT of the fault above, not a distinct failure
     mode. Both mutate the same line, and `prices.length` and `count` differ
     only when the priced rows and the typed count disagree - a state the
     count/rows guard rejects before this line is reached. Measured rather
     than argued: both variants were run in temp copies and produced the
     IDENTICAL five-failure set, scenario names included. Keeping it inflated
     the headline count without testing anything the surviving fault does not
     already cover. The phantom-TPP regression it was named for is still
     guarded by 'count-exceeds-rows' and by the eligibility gate fault. */
  {
    id: 'drop-hadtpp-eligibility-gate',
    label: 'drop the hadTpp eligibility gate so refunds leak onto non-TPP packages',
    file: 'web/assets/js/calc.js',
    find: '      if (!hadTpp[i]) {\n        refund = 0;\n      }',
    replace: '      if (false) {\n        refund = 0;\n      }',
    note: 'a package without TPP is not refundable at all, whatever the include checkbox says'
  },
  {
    id: 'hadtpp-defaults-off',
    label: 'default a missing hadTpp to false instead of true',
    file: 'web/assets/js/calc.js',
    find: '      hadTpp.push(entry.hadTpp === undefined ? true : !!entry.hadTpp);',
    replace: '      hadTpp.push(entry.hadTpp === undefined ? false : !!entry.hadTpp);',
    note: 'hadTpp defaults ON so existing callers and current behaviour are unchanged'
  },
  {
    id: 'nonrefund-rate-reads-input',
    label: 'read the non-refundable rate from input again instead of fixed policy',
    file: 'web/assets/js/calc.js',
    find: '    var nonRefundPercent = REFUND_NONREFUNDABLE_RATE * 100;',
    replace: '    var nonRefundPercent = raw.nonRefundPercent === undefined ? REFUND_NONREFUNDABLE_RATE * 100 : parsePercent(raw.nonRefundPercent);',
    note: 'the 20% rate is fixed policy and must not be overridable by a caller'
  },
  {
    id: 'nonrefund-rate-wrong-value',
    label: 'change the fixed non-refundable rate from 20% to 25%',
    file: 'web/assets/js/calc.js',
    find: '  var REFUND_NONREFUNDABLE_RATE = 0.20;',
    replace: '  var REFUND_NONREFUNDABLE_RATE = 0.25;',
    note: 'the policy rate is 20% on both the single-package and per-package paths'
  },
  {
    id: 'single-package-no-big-total',
    label: 'suppress the big total for a single selected package',
    file: 'web/assets/js/calc.js',
    find: '    var showTotal = selectedCount >= 1;',
    replace: '    var showTotal = selectedCount > 1;',
    note: 'one package must still show the big Total Refund Due'
  },
  {
    id: 'single-package-total-not-derived',
    label: 'require Total Package Price even with a single package (UI-only derive)',
    file: 'web/assets/js/calc.js',
    find: '    var deriveTotalPackagePrice = (count === 1 && totalPackagePriceRaw.replace(/\\s/g, "") === "");',
    replace: '    var deriveTotalPackagePrice = false;',
    note: 'reverts the derive to the HTA-diverging UI-only version'
  },
  {
    id: 'derive-total-for-every-count',
    label: 'derive the total whenever it is blank, not only for a single package',
    file: 'web/assets/js/calc.js',
    find: '    var deriveTotalPackagePrice = (count === 1 && totalPackagePriceRaw.replace(/\\s/g, "") === "");',
    replace: '    var deriveTotalPackagePrice = (totalPackagePriceRaw.replace(/\\s/g, "") === "");',
    note: 'would silently skip reconciliation on multi-package receipts'
  },
  {
    /* qa-jim's round-9 blocking defect, as a permanent fault. Before the
       rendered payment comparison existed this mutation left BOTH gates fully
       green (parity 727/0, build-parity 17/0) because payments were only ever
       compared through legacy-render.js, a harness reimplementation. It is the
       payment-tab twin of the refund-card label faults. */
    id: 'payment-label-drift-web',
    label: 'corrupt a payment line label in the shipping web build',
    file: 'web/assets/js/app.js',
    find: 'lineItem(line.label, fm(line.amount), {',
    replace: "lineItem(line.label + ' MUTATION', fm(line.amount), {",
    suite: 'build-parity',
    note: 'payment labels are rendered at runtime; only a rendered comparison sees them'
  },
  {
    /* The allowlist itself must stay narrow. Widening it to swallow any
       parenthesised note would let real drift through, so a mutation doing
       exactly that must be caught by the allowlist's own guard check. */
    id: 'payment-allowlist-widened',
    label: 'widen the payment allowlist into a catch-all pattern',
    file: 'web/tests/build-parity.test.js',
    find: "    s = s.replace(/:(?=\\s|$)/g, '');",
    replace: "    s = s.replace(/:(?=\\s|$)/g, '').replace(/\\([^)]*\\)/g, '');",
    suite: 'build-parity',
    note: 'an allowlist that absorbs unenumerated differences is worse than none'
  },
  {
    /* B.T's addition: reword a DYNAMICALLY BUILT label in ONE build only.
       This is the fault class the gate was blind to before the rendered
       comparison existed - the string never appears in static markup, so no
       amount of markup extraction could catch it. Judged by build-parity,
       which renders both cards and diffs the visible text. */
    id: 'dynamic-card-label-drift-one-build',
    label: 'reword a runtime-built card label in the HTA only',
    file: 'TCS V5',
    find: ' /> Has TPP</label></div>\'',
    replace: ' /> Had TPP</label></div>\'',
    suite: 'build-parity',
    note: 'runtime-built label drift is invisible to static extraction'
  },
  {
    /* The same class on the RESULT card rather than the input card, and in
       the web build rather than the HTA, so neither side is privileged. */
    id: 'dynamic-result-label-drift-web',
    label: 'reword a runtime-built result label in the web build only',
    file: 'web/assets/js/app.js',
    find: "['Total Non-Refundable', fm(pkg.nonRefundable)]",
    replace: "['Total Nonrefundable', fm(pkg.nonRefundable)]",
    suite: 'build-parity',
    note: 'result-card wording must match the HTA character for character'
  },
  {
    /* B.T's fault 1: drop the implied-true rule so a single package, whose
       checkboxes are not on screen, silently refunds $0.00. The DOM default
       for an absent checkbox is false, which is exactly the trap this rule
       exists to close. */
    id: 'implied-single-package-toggles-dropped',
    label: 'drop the implied-true rule so one package silently refunds $0.00',
    file: 'web/assets/js/calc.js',
    find: '    return parseInt(count, 10) === 1\n      ? { selected: true, hadTpp: true }\n      : null;',
    replace: '    return null;',
    note: 'without this, hiding the card makes single-package refunds pay nothing'
  },
  {
    /* B.T's fault 2: move the Package Price field out of Receipt details in
       ONE build only. Output parity cannot see field placement; this proves
       the extended build-parity gate does. */
    id: 'single-package-slot-moved-web-only',
    label: 'move the single-package price out of Receipt details in the web build only',
    file: 'web/Webapp.html',
    find: '<div class="field" id="partialSinglePackagePriceField" style="display:none">',
    replace: '<div class="field" id="partialSinglePackagePriceFieldMoved" style="display:none">',
    note: 'placement drift in one build; invisible to output parity',
    suite: 'build-parity'
  },
  {
      /* B.T's point 6, fault 1: break the derive by reading the WRONG ROW.
       With one package there is only row 0, so summing every row instead
       would be invisible on a single-package receipt - this instead derives
       from a row that does not exist, which is the realistic slip. */
    id: 'derive-reads-wrong-row',
    label: 'derive the single-package total from the wrong price row',
    file: 'web/assets/js/calc.js',
    find: '      typedTotalPackagePrice = totalPackagePrice;',
    replace: '      typedTotalPackagePrice = roundMoney(prices[prices.length - 1] * 2);',
    note: 'a wrong row silently breaks reconciliation on single-package refunds'
  },
  {
    /* B.T's point 6, fault 2: change a user-visible label in ONE build only.
       parity.test.js cannot see this - it compares calculation output, not
       markup - so it exists to prove build-parity.test.js bites. */
    id: 'hta-label-drift',
    label: 'reword a field label in the HTA only (build-parity must catch it)',
    file: 'TCS V5',
    find: '<label for="partialAmountPaid">Amount Paid</label>',
    replace: '<label for="partialAmountPaid">Amount Received</label>',
    note: 'single-build label drift; caught by build-parity, invisible to output parity',
    suite: 'build-parity'
  },
  {
    id: 'drop-count-rows-check',
    label: 'drop the Number of Packages vs priced rows check entirely',
    file: 'web/assets/js/calc.js',
    find: '    if (prices.length !== count) {',
    replace: '    if (false) {',
    note: 'a count above the priced rows bills phantom TPP and under-refunds'
  },
  /* REMOVED: 'count-rows-allows-greater' (prices.length > count).
     Also an EQUIVALENT MUTANT. The engine scans `for (i = 1; i <= count; i++)`
     over the entries - mirroring the HTA's scan over the generated price
     inputs - so entries beyond the typed count are never read and
     prices.length CANNOT exceed count. `!== count` and `> count` are
     therefore the same predicate in every reachable state. Verified by
     instrumenting the guard across the whole suite (148 calls: 139 with
     rows == count, 9 with rows < count, 0 with rows > count) and by rendering
     both builds with 3 priced rows under a count of 2 - each reads exactly 2.
     Rather than invent a scenario to make a dead branch bite, the truncation
     contract is now asserted directly in parity.test.js, including the silent
     data-loss consequence that a priced row is discarded. */
  {
    id: 'count-rows-fail-early',
    label: 'make the count/rows error `failEarly`, losing the clamp write-back',
    file: 'web/assets/js/calc.js',
    find: '      return failAfterClamp("Number of Packages is " + count + " but " + prices.length +',
    replace: '      return failEarly("Number of Packages is " + count + " but " + prices.length +',
    note: 'the package-count clamp must still reach the field on this error path'
  }
];

/* ------------------------------------------------------------------ utils */

function sha(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function occurrences(hay, needle) {
  var n = 0, i = 0;
  while ((i = hay.indexOf(needle, i)) !== -1) { n++; i += needle.length; }
  return n;
}

function hashOriginals() {
  var out = {};
  NEEDED.forEach(function (rel) {
    out[rel] = sha(fs.readFileSync(path.join(REPO, rel)));
  });
  return out;
}

/* Temp root OUTSIDE the repo. TMPDIR is honoured, so core dumps and copies
   land in the scratch area rather than next to the sources. */
function makeTempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tcs-mutate-'));
}

function copyTree(dest) {
  NEEDED.forEach(function (rel) {
    var to = path.join(dest, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(REPO, rel), to);
  });
}

function rmrf(p) {
  try {
    if (fs.rmSync) fs.rmSync(p, { recursive: true, force: true });
    else fs.rmdirSync(p, { recursive: true });
  } catch (e) { /* temp dir cleanup is best-effort */ }
}

/* Runs a suite in `dir` and parses its own PASSED/FAILED report.
   `truncated` distinguishes "the suite died" from "the suite ran but its
   report did not reach us", which are very different diagnoses.

   `suiteName` selects which gate judges a fault. Most faults are judged by
   parity.test.js (calculation output). Faults that change only USER-VISIBLE
   TEXT in one build are invisible to it by construction and are judged by
   build-parity.test.js instead - that is the whole reason that suite exists. */
var SUITES = {
  'parity': 'web/tests/parity.test.js',
  'build-parity': 'web/tests/build-parity.test.js'
};

function runSuite(dir, suiteName) {
  var rel = SUITES[suiteName || 'parity'];
  var res = child.spawnSync(
    process.execPath,
    ['--max-old-space-size=512', path.join(dir, rel)],
    { cwd: dir, encoding: 'utf8', timeout: 300000, maxBuffer: 32 * 1024 * 1024 }
  );
  var out = (res.stdout || '') + (res.stderr || '');
  var mPass = out.match(/^\s*PASSED:\s*(\d+)/m);
  var mFail = out.match(/^\s*FAILED:\s*(\d+)/m);
  var sawFailureDetail = /^\s*FAIL[ \[]/m.test(out) || /PARITY BROKEN/.test(out) ||
    /BUILDS DIVERGE/.test(out);
  return {
    exit: res.status,
    signal: res.signal,
    /* A real crash: no summary AND no evidence the suite reached its report. */
    crashed: !mFail && !sawFailureDetail,
    /* Ran and clearly failed, but the summary line was lost in transit. */
    truncated: !mFail && sawFailureDetail,
    passed: mPass ? parseInt(mPass[1], 10) : null,
    failed: mFail ? parseInt(mFail[1], 10) : null,
    output: out
  };
}

/* ------------------------------------------------------------------- main */

console.log('');
console.log('Travel Calculator Suite - parity mutation executor');
console.log('repo: ' + REPO);

var before = hashOriginals();
var tmpRoot = makeTempRoot();
console.log('temp root (outside repo): ' + tmpRoot);
console.log('');

var results = [];
var undetected = [];
var hardFail = null;

try {
  /* Baseline: the unmutated copy must be green, or every "detection" below is
     meaningless. */
  var baseDir = path.join(tmpRoot, 'baseline');
  fs.mkdirSync(baseDir, { recursive: true });
  copyTree(baseDir);
  var base = runSuite(baseDir);

  if (base.crashed || base.failed === null) {
    hardFail = 'baseline suite did not run cleanly (exit ' + base.exit + ')';
    if (VERBOSE) console.log(base.output);
  } else if (base.failed !== 0) {
    hardFail = 'baseline suite is not green: ' + base.failed + ' failing';
  }

  /* The build-parity gate judges the label-drift fault, so it must also be
     green on the unmutated copy or that detection would be meaningless. */
  if (!hardFail) {
    var baseBuild = runSuite(baseDir, 'build-parity');
    if (baseBuild.crashed || baseBuild.failed === null) {
      hardFail = 'baseline build-parity did not run cleanly (exit ' + baseBuild.exit + ')';
      if (VERBOSE) console.log(baseBuild.output);
    } else if (baseBuild.failed !== 0) {
      hardFail = 'baseline build-parity is not green: ' + baseBuild.failed + ' failing';
    } else {
      console.log('baseline build-parity: ' + baseBuild.passed + ' passed, 0 failed  (clean)');
    }
  }

  if (!hardFail) {
    console.log('baseline: ' + base.passed + ' passed, ' + base.failed + ' failed  (clean)');
    console.log('');
    console.log('injecting ' + FAULTS.length + ' faults:');
    console.log('');

    FAULTS.forEach(function (f, idx) {
      var dir = path.join(tmpRoot, 'fault-' + (idx + 1) + '-' + f.id);
      fs.mkdirSync(dir, { recursive: true });
      copyTree(dir);

      var target = path.join(dir, f.file);
      var src = fs.readFileSync(target, 'utf8');
      var hits = occurrences(src, f.find);

      var row = { fault: f, failures: null, status: null, passed: null };

      if (hits !== 1) {
        /* The code moved out from under the fault definition. Treat as a hard
           error: an unmatched search string is NOT evidence of anything. */
        row.status = 'STALE';
        row.detail = 'search string matched ' + hits + ' times, expected exactly 1';
        undetected.push(row);
      } else {
        fs.writeFileSync(target, src.replace(f.find, f.replace), 'utf8');
        var r = runSuite(dir, f.suite);
        row.passed = r.passed;
        row.failures = r.failed;

        if (r.crashed) {
          /* The suite never reached its report. Not a clean assertion, so it
             is not counted as detection. */
          row.status = 'CRASH';
          row.detail = 'suite crashed (exit ' + r.exit + (r.signal ? ', signal ' + r.signal : '') + ')';
          undetected.push(row);
        } else if (r.truncated) {
          /* The suite clearly failed but its summary line was lost. Treat as
             detected, and say so, rather than reporting a phantom crash. */
          row.status = 'DETECTED*';
          row.detail = 'failures seen, count line truncated';
        } else if (r.failed > 0) {
          row.status = 'DETECTED';
        } else {
          row.status = 'UNDETECTED';
          undetected.push(row);
        }
        if (VERBOSE) {
          console.log('--- output for ' + f.id + ' ---');
          console.log(r.output.trim());
          console.log('');
        }
      }

      results.push(row);
      var count = row.failures === null ? '   -' : String(row.failures).padStart(4);
      console.log('  ' + String(idx + 1).padStart(2) + '. ' +
                  row.status.padEnd(11) + count + ' failures  ' + f.id +
                  (row.detail ? '  [' + row.detail + ']' : ''));
    });
  }
} finally {
  rmrf(tmpRoot);
}

/* Integrity: the real sources must be untouched. */
var after = hashOriginals();
var tampered = NEEDED.filter(function (rel) { return before[rel] !== after[rel]; });

console.log('');
if (tampered.length) {
  console.log('INTEGRITY FAILURE - these repo files changed during the run:');
  tampered.forEach(function (rel) { console.log('  ' + rel); });
  process.exit(1);
}
console.log('integrity: all ' + NEEDED.length + ' source files unchanged (sha256 verified before/after)');

if (hardFail) {
  console.log('');
  console.log('RESULT: ' + hardFail);
  process.exit(1);
}

if (MARKDOWN) {
  console.log('');
  console.log('| Injected fault | Failures |');
  console.log('| --- | --- |');
  results.forEach(function (r) {
    console.log('| ' + r.fault.label + ' | ' + (r.failures === null ? 'n/a' : r.failures) + ' |');
  });
}

console.log('');
if (undetected.length) {
  console.log('RESULT: ' + undetected.length + ' of ' + FAULTS.length +
              ' faults NOT detected - the parity suite does not constrain them:');
  undetected.forEach(function (r) {
    console.log('  - ' + r.fault.id + ' (' + r.fault.note + ')' +
                (r.detail ? ': ' + r.detail : ''));
  });
  process.exit(1);
}

console.log('RESULT: all ' + FAULTS.length + ' faults detected - the parity suite ' +
            'mechanically catches drift on either side');
process.exit(0);
