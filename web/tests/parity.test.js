/*!
 * parity.test.js - proves the web port reproduces the HTA byte-for-byte.
 *
 * Strategy: for every scenario, run the ORIGINAL HTA code (via hta-sandbox)
 * and the PORTED code (via legacy-render), then assert the resulting
 * error/summary/results HTML strings are identical. Any divergence in a
 * number, a rounding step, a message, or even a label is a failure.
 *
 * Run: node web/tests/parity.test.js
 */
'use strict';

var path = require('path');
var assert = require('assert');
var sandboxLib = require('./hta-sandbox.js');
var legacy = require('./legacy-render.js');
var TCSCalc = require('../assets/js/calc.js');

var HTA_PATH = path.resolve(__dirname, '..', '..', 'TCS V5');
var sandbox = sandboxLib.createSandbox(HTA_PATH);

/* Golden expectations for the merged-away Refund tab, captured from the real
   HTA at 513f990. See checkRefund below. */
var GOLDEN = require('./fixtures/refund-golden.json');

var passed = 0;
var failed = 0;
var failures = [];

function compare(kind, name, htaOut, portOut) {
  /* The clamp's visible side effect (the value written back into the count
     field) is compared alongside the rendered HTML. */
  var fields = ['error', 'summary', 'results', 'totalPaymentsField', 'packageCountField'];
  var mismatches = [];
  fields.forEach(function (f) {
    if (!(f in htaOut) && !(f in portOut)) return;
    var a = htaOut[f] == null ? '' : String(htaOut[f]);
    var b = portOut[f] == null ? '' : String(portOut[f]);
    if (a !== b) mismatches.push({ field: f, hta: a, port: b });
  });

  if (mismatches.length === 0) {
    passed++;
    return;
  }
  failed++;
  failures.push({ kind: kind, name: name, mismatches: mismatches });
}

function checkPayments(name, raw) {
  compare('payments', name, sandbox.runPayments(raw), legacy.renderPayments(raw));
}
/* The HTA's Refund tab was merged away by spec item 1, so there is no longer
   an HTA `calculateRefund` to diff against live. These scenarios are NOT
   deleted: `computeRefund` is still live product code, and it carries one
   guard the partial path does not ("Please enter valid non-negative numbers.")
   plus `formula` and `stamp` output fields nothing else produces.

   Instead each scenario is asserted against a GOLDEN FIXTURE captured from the
   real HTA's `calculateRefund` at 513f990, before the tab was removed
   (web/tests/fixtures/refund-golden.json, regenerate with
   `node web/tests/capture-refund-golden.js` against an HTA that still has the
   tab). That keeps the original legacy code as the source of truth rather than
   comparing the port against itself, which `legacy.renderRefund` would do -
   it calls `computeRefund` internally, so diffing the two would be a
   tautology that can never fail.

   Equivalence of the MATH with the surviving single-package path was proved
   separately: 392 of 392 input combinations where both succeed agree. */
function checkRefund(name, raw) {
  var expected = GOLDEN[name];
  if (!expected) {
    throw new Error('no golden fixture for refund scenario: ' + name +
      ' (regenerate with capture-refund-golden.js)');
  }
  compare('refund', name, expected, legacy.renderRefund(raw, new Date(sandbox.frozenMs)));
}
function checkPartial(name, raw) {
  compare('partialRefund', name, sandbox.runPartialRefund(raw), legacy.renderPartialRefund(raw));
}

function payRaw(over) {
  var base = {
    packagePrice: '2500', depositType: 'percent', depositPercent: '20',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'yes'
  };
  Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
  return base;
}

/* =====================================================================
 * 1) PAYMENT CALCULATOR
 * =================================================================== */

/* Defaults and the headline happy path */
checkPayments('defaults 2500/20%/6/yes', payRaw());
checkPayments('defaults, first does not match', payRaw({ firstMatchesDeposit: 'no' }));

/* Cent-adjustment stress: balances that do not divide evenly.
   e.g. 3 payments over a balance ending in .01 forces the final payment to absorb drift. */
var centStress = [
  ['2500', '3'], ['2500', '7'], ['1000', '3'], ['1000', '6'], ['1000', '7'],
  ['999.99', '3'], ['0.01', '3'], ['0.02', '3'], ['0.03', '3'], ['100.01', '3'],
  ['1234.56', '7'], ['4923.00', '9'], ['5000', '11'], ['3333.33', '3'],
  ['9999.99', '13'], ['7777.77', '6'], ['0.07', '7'], ['10.10', '3'],
  ['2500.005', '3'], ['1.005', '3'], ['8888.88', '17'], ['250.25', '4']
];
centStress.forEach(function (c) {
  checkPayments('cent-stress price=' + c[0] + ' n=' + c[1] + ' match=yes',
    payRaw({ packagePrice: c[0], totalPayments: c[1] }));
  checkPayments('cent-stress price=' + c[0] + ' n=' + c[1] + ' match=no',
    payRaw({ packagePrice: c[0], totalPayments: c[1], firstMatchesDeposit: 'no' }));
});

/* Payment-count boundaries, including the n=1 + firstMatches case where the
   remaining schedule is empty (paymentCount === 0). */
['1', '2', '3', '12', '24', '36', '60'].forEach(function (n) {
  checkPayments('n=' + n + ' match=yes', payRaw({ totalPayments: n }));
  checkPayments('n=' + n + ' match=no', payRaw({ totalPayments: n, firstMatchesDeposit: 'no' }));
});

/* Invalid payment counts */
['0', '-1', '-5', '', 'abc', 'NaN'].forEach(function (n) {
  checkPayments('invalid n="' + n + '"', payRaw({ totalPayments: n }));
});

/* Fractional payment counts - parseInt truncates. Covered because staff can type them. */
['6.7', '3.2', '1.9', '0.5'].forEach(function (n) {
  checkPayments('fractional n="' + n + '"', payRaw({ totalPayments: n }));
});

/* Negative and malformed prices */
['-1', '-0.01', '-2500', '', 'abc', '$', '.', '-'].forEach(function (p) {
  checkPayments('invalid price="' + p + '"', payRaw({ packagePrice: p }));
});

/* Permissive parseFloat prefix behaviour, preserved from the HTA */
['2500abc', '25 00', '2,500', '$2500', '2500.555', '1e3', '0x10', ' 2500 ', '+2500', '.5'].forEach(function (p) {
  checkPayments('loose price="' + p + '"', payRaw({ packagePrice: p }));
});

/* Deposit: percentage mode */
['0', '20', '25', '33.33', '50', '100', '150', '0.5', '7.77'].forEach(function (d) {
  checkPayments('depositPercent=' + d, payRaw({ depositPercent: d }));
  checkPayments('depositPercent=' + d + ' match=no', payRaw({ depositPercent: d, firstMatchesDeposit: 'no' }));
});
['-1', '-0.01', '', 'abc'].forEach(function (d) {
  checkPayments('invalid depositPercent="' + d + '"', payRaw({ depositPercent: d }));
});

/* Deposit: dollar mode, including the rounding-to-dollar note text */
['0', '500', '500.49', '500.50', '500.51', '499.999', '2500', '3000', '1234.56'].forEach(function (d) {
  checkPayments('depositAmount=' + d, payRaw({ depositType: 'amount', depositAmount: d }));
  checkPayments('depositAmount=' + d + ' match=no', payRaw({ depositType: 'amount', depositAmount: d, firstMatchesDeposit: 'no' }));
});
['-1', '-0.01', '', 'abc'].forEach(function (d) {
  checkPayments('invalid depositAmount="' + d + '"', payRaw({ depositType: 'amount', depositAmount: d }));
});

/* Over-deposit: deposit >= price drives negative remainders. The HTA does NOT
   block this, so the port must reproduce the same negative schedule. */
checkPayments('over-deposit percent 150%', payRaw({ depositPercent: '150' }));
checkPayments('over-deposit amount 3000 on 2500', payRaw({ depositType: 'amount', depositAmount: '3000' }));
checkPayments('over-deposit exact 2500 match=yes', payRaw({ depositType: 'amount', depositAmount: '2500' }));
checkPayments('over-deposit exact 2500 match=no', payRaw({ depositType: 'amount', depositAmount: '2500', firstMatchesDeposit: 'no' }));
checkPayments('deposit 100% match=yes', payRaw({ depositPercent: '100' }));
checkPayments('deposit 100% match=no', payRaw({ depositPercent: '100', firstMatchesDeposit: 'no' }));

/* Zero-value edges */
checkPayments('price 0 match=yes', payRaw({ packagePrice: '0' }));
checkPayments('price 0 match=no', payRaw({ packagePrice: '0', firstMatchesDeposit: 'no' }));
checkPayments('price 0 deposit 0', payRaw({ packagePrice: '0', depositPercent: '0' }));

/* Unknown deposit type falls through to the dollar branch in the HTA */
checkPayments('unknown depositType', payRaw({ depositType: 'weird' }));

/* Large values */
checkPayments('large price', payRaw({ packagePrice: '9999999.99', totalPayments: '23' }));
checkPayments('very large price', payRaw({ packagePrice: '123456789.01', totalPayments: '7' }));

/* =====================================================================
 * 2) REFUND CALCULATOR
 * =================================================================== */

var refundCases = [
  ['typical', { totalCost: '2500', amountPaid: '2000', tpp: '481' }],
  ['exact zero refund', { totalCost: '2500', amountPaid: '981', tpp: '481' }],
  ['one cent above zero', { totalCost: '2500', amountPaid: '981.01', tpp: '481' }],
  ['one cent below zero', { totalCost: '2500', amountPaid: '980.99', tpp: '481' }],
  ['floored at zero', { totalCost: '2500', amountPaid: '100', tpp: '481' }],
  ['all zeros', { totalCost: '0', amountPaid: '0', tpp: '0' }],
  ['zero tpp', { totalCost: '2500', amountPaid: '2500', tpp: '0' }],
  ['zero cost', { totalCost: '0', amountPaid: '500', tpp: '100' }],
  ['paid above cost', { totalCost: '2500', amountPaid: '5000', tpp: '481' }],
  ['rounding .005 up', { totalCost: '1000.05', amountPaid: '500', tpp: '0' }],
  ['rounding odd cents', { totalCost: '4923.33', amountPaid: '3000.77', tpp: '481.19' }],
  ['20% of odd cents', { totalCost: '333.33', amountPaid: '300', tpp: '0' }],
  ['half cent base', { totalCost: '0.05', amountPaid: '1', tpp: '0' }],
  ['tiny values', { totalCost: '0.01', amountPaid: '0.01', tpp: '0.01' }],
  ['large values', { totalCost: '999999.99', amountPaid: '888888.88', tpp: '4810.55' }],
  ['fractional cents input', { totalCost: '2500.004', amountPaid: '2000.006', tpp: '481.005' }]
];
refundCases.forEach(function (c) { checkRefund(c[0], c[1]); });

/* Refund validation: blanks, malformed, negatives */
[
  ['blank all', { totalCost: '', amountPaid: '', tpp: '' }],
  ['blank cost', { totalCost: '', amountPaid: '2000', tpp: '481' }],
  ['blank paid', { totalCost: '2500', amountPaid: '', tpp: '481' }],
  ['blank tpp', { totalCost: '2500', amountPaid: '2000', tpp: '' }],
  ['alpha cost', { totalCost: 'abc', amountPaid: '2000', tpp: '481' }],
  ['negative cost', { totalCost: '-2500', amountPaid: '2000', tpp: '481' }],
  ['negative paid', { totalCost: '2500', amountPaid: '-2000', tpp: '481' }],
  ['negative tpp', { totalCost: '2500', amountPaid: '2000', tpp: '-481' }],
  ['all negative', { totalCost: '-1', amountPaid: '-1', tpp: '-1' }],
  ['dot only', { totalCost: '.', amountPaid: '.', tpp: '.' }]
].forEach(function (c) { checkRefund('invalid ' + c[0], c[1]); });

/* The refund tab uses parseFloat, so comma/dollar formats parse loosely.
   This documents and locks that legacy behaviour. */
[
  ['comma cost', { totalCost: '2,500', amountPaid: '2000', tpp: '481' }],
  ['dollar cost', { totalCost: '$2500', amountPaid: '2000', tpp: '481' }],
  ['trailing text', { totalCost: '2500usd', amountPaid: '2000', tpp: '481' }],
  ['spaced', { totalCost: ' 2500 ', amountPaid: ' 2000 ', tpp: ' 481 ' }]
].forEach(function (c) { checkRefund('loose ' + c[0], c[1]); });

/* =====================================================================
 * 3) PARTIAL PACKAGE REFUNDS
 * =================================================================== */

function pkgs(list) {
  return list.map(function (p) {
    return Array.isArray(p) ? { price: String(p[0]), selected: !!p[1] } : { price: String(p), selected: false };
  });
}

/* `totalPackagePrice` defaults to the EXACT sum of the supplied package rows,
   so every pre-existing scenario still reconciles and keeps testing what it
   was written to test. Without this, a blank total would send ~45 scenarios
   down the "please complete..." path and quietly delete their coverage.
   Pass totalPackagePrice explicitly to exercise a mismatch. */
function sumPackagePrices(list) {
  var cents = 0;
  (list || []).forEach(function (p) {
    if (p === null || p === undefined) return;
    var v = TCSCalc.parseMoney(p.price);
    if (isNaN(v) || !isFinite(v)) return;
    cents += Math.round(v * 100);
  });
  return (cents / 100).toFixed(2);
}

function partialRaw(over) {
  var base = { packageCount: '5', tpp: '481', nonRefundPercent: '20',
               totalPackagePrice: null, amountPaid: '', packages: [] };
  Object.keys(over || {}).forEach(function (k) { base[k] = over[k]; });
  if (base.totalPackagePrice === null) {
    base.totalPackagePrice = (base.packages && base.packages.length)
      ? sumPackagePrices(base.packages)
      : '';
  }
  return base;
}

/* Realistic receipt: 5 equal packages, part paid */
checkPartial('5 equal packages, one selected', partialRaw({
  packageCount: '5', amountPaid: '10000',
  packages: pkgs([['4923.00', true], '4923.00', '4923.00', '4923.00', '4923.00'])
}));

/* Equal prices must yield identical allocations - the stated policy intent */
checkPartial('equal prices identical results', partialRaw({
  packageCount: '3', amountPaid: '6000',
  packages: pkgs([['1000', true], ['1000', true], ['1000', true]])
}));

/* Proportional split across unequal prices */
checkPartial('unequal proportional', partialRaw({
  packageCount: '3', amountPaid: '5000',
  packages: pkgs([['1000', true], ['2000', true], ['3000', true]])
}));

/* Multi-select totals */
checkPartial('two of four selected', partialRaw({
  packageCount: '4', amountPaid: '8000',
  packages: pkgs([['2000', true], '2500', ['3000', true], '1500'])
}));
checkPartial('all selected', partialRaw({
  packageCount: '4', amountPaid: '8000',
  packages: pkgs([['2000', true], ['2500', true], ['3000', true], ['1500', true]])
}));
checkPartial('none selected', partialRaw({
  packageCount: '3', amountPaid: '4000',
  packages: pkgs(['1000', '2000', '3000'])
}));

/* TPP-shortfall branch: paid < total TPP triggers the even per-package split */
checkPartial('paid below total tpp', partialRaw({
  packageCount: '5', amountPaid: '1000',
  packages: pkgs([['4923.00', true], '4923.00', '4923.00', '4923.00', '4923.00'])
}));
checkPartial('paid exactly total tpp', partialRaw({
  packageCount: '5', amountPaid: '2405',
  packages: pkgs([['4923.00', true], '4923.00', '4923.00', '4923.00', '4923.00'])
}));
checkPartial('paid one cent below total tpp', partialRaw({
  packageCount: '5', amountPaid: '2404.99',
  packages: pkgs([['1000', true], '1000', '1000', '1000', '1000'])
}));
checkPartial('paid one cent above total tpp', partialRaw({
  packageCount: '5', amountPaid: '2405.01',
  packages: pkgs([['1000', true], '1000', '1000', '1000', '1000'])
}));
checkPartial('tpp shortfall uneven division', partialRaw({
  packageCount: '3', amountPaid: '1000',
  packages: pkgs([['1000', true], ['1000', true], ['1000', true]])
}));

/* Full payment of the entire trip value */
checkPartial('paid full trip value', partialRaw({
  packageCount: '2', amountPaid: '2962',
  packages: pkgs([['1000', true], ['1000', true]])
}));

/* Over-payment must be rejected at the trip-value guard */
checkPartial('overpaid by one cent', partialRaw({
  packageCount: '2', amountPaid: '2962.01',
  packages: pkgs([['1000', true], ['1000', true]])
}));
checkPartial('wildly overpaid', partialRaw({
  packageCount: '2', amountPaid: '999999',
  packages: pkgs([['1000', true], ['1000', true]])
}));

/* Zero-price packages: totalPackagePrice === 0 guard */
checkPartial('all zero prices', partialRaw({
  packageCount: '2', amountPaid: '962',
  packages: pkgs([['0', true], ['0', true]])
}));
checkPartial('mixed zero price', partialRaw({
  packageCount: '3', amountPaid: '2000',
  packages: pkgs([['0', true], ['1000', true], ['0', true]])
}));
checkPartial('zero tpp zero price', partialRaw({
  packageCount: '2', tpp: '0', amountPaid: '0',
  packages: pkgs([['0', true], ['0', true]])
}));

/* Non-refundable percentage boundaries */
['0', '20', '50', '99.99', '100'].forEach(function (p) {
  checkPartial('nonRefundPercent=' + p, partialRaw({
    packageCount: '2', nonRefundPercent: p, amountPaid: '3000',
    packages: pkgs([['1000', true], ['1000', true]])
  }));
});
['100.01', '101', '1000', '-1', '-0.01', '', 'abc'].forEach(function (p) {
  checkPartial('invalid nonRefundPercent="' + p + '"', partialRaw({
    packageCount: '2', nonRefundPercent: p, amountPaid: '3000',
    packages: pkgs([['1000', true], ['1000', true]])
  }));
});

/* parseMoney strictness on TPP / amount paid / prices - the partial tab's
   strict parser rejects what the other tabs accept. Locked deliberately. */
[
  ['comma price ok', '1,000', '3000'],
  ['dollar price ok', '$1000', '3000'],
  ['dollar comma price ok', '$1,000.00', '3000'],
  ['three decimals rejected', '1000.123', '3000'],
  ['alpha rejected', '1000abc', '3000'],
  ['exponent rejected', '1e3', '3000'],
  ['dot rejected', '.', '3000'],
  ['minus rejected', '-', '3000'],
  ['empty rejected', '', '3000'],
  ['negative rejected', '-1000', '3000']
].forEach(function (c) {
  checkPartial('price parse ' + c[0], partialRaw({
    packageCount: '2', amountPaid: c[2],
    packages: pkgs([[c[1], true], ['1000', true]])
  }));
});
[
  ['comma paid', '3,000'], ['dollar paid', '$3000'], ['three decimals paid', '3000.123'],
  ['alpha paid', '3000abc'], ['empty paid', ''], ['negative paid', '-3000'], ['dot paid', '.']
].forEach(function (c) {
  checkPartial('paid parse ' + c[0], partialRaw({
    packageCount: '2', amountPaid: c[1],
    packages: pkgs([['1000', true], ['1000', true]])
  }));
});
[
  ['comma tpp', '4,81'], ['dollar tpp', '$481'], ['three decimals tpp', '481.123'],
  ['alpha tpp', '481abc'], ['empty tpp', ''], ['negative tpp', '-481']
].forEach(function (c) {
  checkPartial('tpp parse ' + c[0], partialRaw({
    packageCount: '2', tpp: c[1], amountPaid: '3000',
    packages: pkgs([['1000', true], ['1000', true]])
  }));
});

/* Package-count validity and the count/rows mismatch branch
   (fewer rows than count -> HTA skips missing rows via `continue`) */
['0', '-1', '', 'abc'].forEach(function (c) {
  checkPartial('invalid count="' + c + '"', partialRaw({
    packageCount: c, amountPaid: '3000', packages: pkgs([['1000', true]])
  }));
});
checkPartial('count 3 but 2 rows', partialRaw({
  packageCount: '3', amountPaid: '3000',
  packages: pkgs([['1000', true], ['1000', true]])
}));
checkPartial('count 1 single package', partialRaw({
  packageCount: '1', amountPaid: '1481',
  packages: pkgs([['1000', true]])
}));
/* Single-package mode: the typed total is left BLANK and must be derived from
   the one price row, identically in both builds. An explicit '' is passed so
   partialRaw's auto-reconcile does not fill it in.

   This pair of scenarios is what the UI-only version of the feature failed:
   the web app hid the field and filled it in behind the scenes while the HTA
   still demanded it, so the two builds required different inputs. Driving the
   blank through BOTH engines is the only way that shows up here. */
checkPartial('count 1 blank total is derived', partialRaw({
  packageCount: '1', amountPaid: '2481', tpp: '481',
  totalPackagePrice: '',
  packages: pkgs([['2000', true]])
}));
checkPartial('count 1 blank total, package not selected', partialRaw({
  packageCount: '1', amountPaid: '2481', tpp: '481',
  totalPackagePrice: '',
  packages: pkgs([['2000', false]])
}));
/* SINGLE-PACKAGE LAYOUT (Cody's change): the card is gone, so NEITHER
   checkbox is on screen. An absent include-in-refund control reads as false,
   which would silently refund $0.00 - these scenarios drive that exact layout
   through both builds so the implied-true rule is actually exercised. */
checkPartial('single-package layout, no checkboxes on screen', {
  packageCount: '1', amountPaid: '2481', tpp: '481',
  totalPackagePrice: '',
  singlePackageLayout: true,
  singlePackagePrice: '2000'
});
checkPartial('single-package layout with a comma-formatted price', {
  packageCount: '1', amountPaid: '2481', tpp: '481',
  totalPackagePrice: '',
  singlePackageLayout: true,
  singlePackagePrice: '2,000'
});
checkPartial('single-package layout, partial payment', {
  packageCount: '1', amountPaid: '1200', tpp: '481',
  totalPackagePrice: '',
  singlePackageLayout: true,
  singlePackagePrice: '2000'
});
checkPartial('single-package layout, blank price errors', {
  packageCount: '1', amountPaid: '2481', tpp: '481',
  totalPackagePrice: '',
  singlePackageLayout: true,
  singlePackagePrice: ''
});

checkPartial('count 2 blank total still errors', partialRaw({
  packageCount: '2', amountPaid: '2400', tpp: '200',
  totalPackagePrice: '',
  packages: pkgs([['1000', true], ['1000', true]])
}));
checkPartial('count 2 with hole in row 1', partialRaw({
  packageCount: '2', amountPaid: '3000', packages: [null, { price: '1000', selected: true }]
}));

/* Rounding stress on allocation: prices that force repeating-decimal shares */
checkPartial('thirds allocation', partialRaw({
  packageCount: '3', amountPaid: '5443',
  packages: pkgs([['1000', true], ['1000', true], ['1000', true]])
}));
checkPartial('sevenths allocation', partialRaw({
  packageCount: '7', amountPaid: '10000',
  packages: pkgs([['1000', true], ['1000', true], ['1000', true], ['1000', true], ['1000', true], ['1000', true], ['1000', true]])
}));
checkPartial('odd cent prices', partialRaw({
  packageCount: '3', amountPaid: '7777.77',
  packages: pkgs([['1234.56', true], ['2345.67', true], ['3456.78', true]])
}));
checkPartial('one cent paid', partialRaw({
  packageCount: '2', amountPaid: '0.01',
  packages: pkgs([['1000', true], ['1000', true]])
}));
checkPartial('large receipt', partialRaw({
  packageCount: '10', amountPaid: '49230',
  packages: pkgs([['4923.00', true], '4923.00', '4923.00', '4923.00', '4923.00',
                  '4923.00', '4923.00', '4923.00', '4923.00', ['4923.00', true]])
}));

/* Many packages, to exercise accumulation drift */
var many = [];
for (var m = 0; m < 25; m++) many.push([String(1000 + m), m % 3 === 0]);
checkPartial('25 packages mixed selection', partialRaw({
  packageCount: '25', amountPaid: '30000', packages: pkgs(many)
}));

/* =====================================================================
 * 1b) PAYMENT COUNT BOUNDS  (QA blocker: unbounded totalPayments)
 *
 * Both builds now reject non-finite input and silently clamp the count to
 * MAX_PAYMENTS (120), following the Partial Refunds tab's existing clamp-to-50
 * precedent. The HTA writes the clamped value back into the visible field, and
 * the port reports it via `clampedPaymentCount` for the UI to mirror.
 * =================================================================== */

/* Cap boundary: 119 and 120 pass through untouched, 121 clamps to 120. */
['119', '120', '121', '122', '200'].forEach(function (n) {
  checkPayments('cap boundary n=' + n + ' match=yes', payRaw({ totalPayments: n }));
  checkPayments('cap boundary n=' + n + ' match=no', payRaw({ totalPayments: n, firstMatchesDeposit: 'no' }));
});

/* Values that previously completed slowly or exhausted memory. */
['121', '500', '1000', '100000', '999999999', '2147483647'].forEach(function (n) {
  checkPayments('clamped large n=' + n, payRaw({ totalPayments: n, firstMatchesDeposit: 'no' }));
});

/* Non-finite and malformed counts. */
['Infinity', '-Infinity', 'NaN', '1e500', '-1e500'].forEach(function (n) {
  checkPayments('non-finite count="' + n + '"', payRaw({ totalPayments: n }));
  checkPayments('non-finite count="' + n + '" match=no', payRaw({ totalPayments: n, firstMatchesDeposit: 'no' }));
});

/* Non-finite MONEY fields. parseFloat returns a real Infinity here, which the
   old isNaN-only guards let through into the arithmetic. */
['Infinity', '-Infinity', '1e500'].forEach(function (v) {
  checkPayments('non-finite price="' + v + '"', payRaw({ packagePrice: v }));
  checkPayments('non-finite depositPercent="' + v + '"', payRaw({ depositPercent: v }));
  checkPayments('non-finite depositAmount="' + v + '"', payRaw({ depositType: 'amount', depositAmount: v }));
});

/* The clamp must not disturb the cent-adjustment at the cap. */
['2500', '1000.01', '999.99', '0.07', '1234.56'].forEach(function (p) {
  checkPayments('cap cent-adjust price=' + p + ' n=120', payRaw({ packagePrice: p, totalPayments: '120', firstMatchesDeposit: 'no' }));
  checkPayments('cap cent-adjust price=' + p + ' n=121', payRaw({ packagePrice: p, totalPayments: '121', firstMatchesDeposit: 'no' }));
});

/* =====================================================================
 * 1c) CLAMP WRITE-BACK ON ERROR PATHS  (QA round-2 blocker)
 *
 * The clamp and the field write happen BEFORE later validation in the HTA, so
 * an over-cap count combined with a *different* invalid field must still leave
 * the corrected count on screen. Previously only successful paths exercised
 * the write-back, which is exactly why this slipped through.
 *
 * Ordering in calculatePayments is load-bearing:
 *   isNaN -> non-finite -> price<0 -> count<1 -> CLAMP -> deposit validation
 * so a bad PRICE reports the count as typed (clamp not yet reached), while a
 * bad DEPOSIT reports the clamped count. Both directions are asserted.
 * =================================================================== */

/* QA-Jim's exact reproduction. */
checkPayments('JIM-1 over-cap + bad deposit type',
  payRaw({ totalPayments: '999.99', depositType: 'weird', depositAmount: '$2500' }));

/* Over-cap count + each class of deposit error (all AFTER the clamp). */
[
  ['bad deposit percent', { depositPercent: 'abc' }],
  ['empty deposit percent', { depositPercent: '' }],
  ['negative deposit percent', { depositPercent: '-1' }],
  ['deposit percent > 100', { depositPercent: '101' }],
  ['infinite deposit percent', { depositPercent: 'Infinity' }],
  ['bad deposit amount', { depositType: 'amount', depositAmount: 'abc' }],
  ['empty deposit amount', { depositType: 'amount', depositAmount: '' }],
  ['negative deposit amount', { depositType: 'amount', depositAmount: '-5' }],
  ['infinite deposit amount', { depositType: 'amount', depositAmount: 'Infinity' }],
  ['deposit exceeds price', { depositType: 'amount', depositAmount: '999999' }],
  ['malformed currency deposit', { depositType: 'amount', depositAmount: '$2,500.00.00' }],
  /* 'weird' falls through to the amount branch in both builds. The amount must
     be genuinely invalid for this to test an error path: '$2500' was only an
     error while money fields used parseFloat, and parseMoney now accepts it. */
  ['unknown deposit type', { depositType: 'weird', depositAmount: 'abc' }],
  /* Retained as a parity scenario: unknown type + a now-VALID currency amount.
     Not an error path - it checks both builds agree on the fallthrough. */
  ['unknown deposit type, valid amount', { depositType: 'weird', depositAmount: '$2500' }]
].forEach(function (c) {
  ['121', '500', '999999999'].forEach(function (n) {
    var raw = payRaw(c[1]);
    raw.totalPayments = n;
    checkPayments('over-cap n=' + n + ' + ' + c[0], raw);
  });
});

/* Errors that are rejected BEFORE the clamp: the field must stay as typed. */
[
  ['negative price', { packagePrice: '-1' }],
  ['non-finite price', { packagePrice: 'Infinity' }],
  ['blank price', { packagePrice: '' }],
  ['non-numeric price', { packagePrice: 'abc' }]
].forEach(function (c) {
  ['121', '500', '999999999'].forEach(function (n) {
    var raw = payRaw(c[1]);
    raw.totalPayments = n;
    checkPayments('pre-clamp reject n=' + n + ' + ' + c[0], raw);
  });
});

/* =====================================================================
 * 3c) PARTIAL CLAMP WRITE-BACK ON ERROR PATHS  (QA round-2 blocker)
 *
 * Ordering in calculatePartialRefund:
 *   isNaN -> non-finite -> CLAMP -> negatives -> pct>100 -> prices -> overpay
 * so the clamp precedes every error below and all of them must report the
 * clamped count.
 * =================================================================== */

/* QA-Jim's exact reproduction. */
checkPartial('JIM-2 over-cap + negative paid + out-of-range pct',
  partialRaw({ packageCount: '51', amountPaid: '-0.01', nonRefundPercent: '999.99',
               packages: pkgs([['1000', true]]) }));

[
  ['negative tpp', { tpp: '-1', amountPaid: '1000' }],
  ['negative amount paid', { amountPaid: '-0.01' }],
  ['negative percentage', { nonRefundPercent: '-1', amountPaid: '1000' }],
  ['percentage > 100', { nonRefundPercent: '150', amountPaid: '1000' }],
  ['percentage 999.99', { nonRefundPercent: '999.99', amountPaid: '1000' }],
  ['malformed price 3dp', { amountPaid: '1000', packages: pkgs([['1000.123', true]]) }],
  ['malformed currency price', { amountPaid: '1000', packages: pkgs([['$1,000.00.00', true]]) }],
  ['non-numeric price', { amountPaid: '1000', packages: pkgs([['abc', true]]) }],
  ['negative price', { amountPaid: '1000', packages: pkgs([['-1', true]]) }],
  ['infinite price', { amountPaid: '1000', packages: pkgs([['Infinity', true]]) }],
  ['missing rows', { amountPaid: '1000', packages: [] }],
  ['overpay beyond trip value', { amountPaid: '99999999' }]
].forEach(function (c) {
  ['51', '60', '50000000'].forEach(function (n) {
    var raw = partialRaw(c[1]);
    raw.packageCount = n;
    if (!('packages' in c[1])) raw.packages = pkgs([['1000', true]]);
    checkPartial('over-cap count=' + n + ' + ' + c[0], raw);
  });
});

/* Rejected BEFORE the clamp: field stays as typed. */
[
  ['blank tpp', { tpp: '', amountPaid: '1000' }],
  ['blank percentage', { nonRefundPercent: '', amountPaid: '1000' }],
  ['blank amount paid', { amountPaid: '' }],
  ['non-finite amount paid', { amountPaid: 'Infinity' }],
  ['non-finite tpp', { tpp: 'Infinity', amountPaid: '1000' }],
  ['non-finite percentage', { nonRefundPercent: 'Infinity', amountPaid: '1000' }]
].forEach(function (c) {
  ['51', '50000000'].forEach(function (n) {
    var raw = partialRaw(c[1]);
    raw.packageCount = n;
    if (!('packages' in c[1])) raw.packages = pkgs([['1000', true]]);
    checkPartial('pre-clamp reject count=' + n + ' + ' + c[0], raw);
  });
});

/* =====================================================================
 * 2b) REFUND NON-FINITE GUARDS
 * =================================================================== */
[
  ['infinite cost', { totalCost: 'Infinity', amountPaid: '2000', tpp: '481' }],
  ['infinite paid', { totalCost: '2500', amountPaid: 'Infinity', tpp: '481' }],
  ['infinite tpp', { totalCost: '2500', amountPaid: '2000', tpp: 'Infinity' }],
  ['negative infinite cost', { totalCost: '-Infinity', amountPaid: '2000', tpp: '481' }],
  ['all infinite', { totalCost: 'Infinity', amountPaid: 'Infinity', tpp: 'Infinity' }],
  ['overflow literal', { totalCost: '1e500', amountPaid: '2000', tpp: '481' }]
].forEach(function (c) { checkRefund('non-finite ' + c[0], c[1]); });

/* =====================================================================
 * 3b) PARTIAL REFUND COUNT BOUNDS + NON-FINITE GUARDS
 *
 * The allocation loop runs `count` times regardless of how many price rows
 * exist, so the 50-package ceiling is now enforced in the calculation too.
 * =================================================================== */

/* Package-count cap boundary, with rows supplied up to the cap. */
[['49', 49], ['50', 50], ['51', 51], ['60', 60]].forEach(function (c) {
  var rows = [];
  for (var k = 0; k < c[1]; k++) rows.push([String(1000 + k), k === 0]);
  checkPartial('pkg cap boundary count=' + c[0], partialRaw({
    packageCount: c[0], amountPaid: '30000', packages: pkgs(rows)
  }));
});

/* Huge counts with only a couple of rows on screen - the slow path. */
['51', '1000', '50000000', '999999999'].forEach(function (n) {
  checkPartial('pkg clamped count=' + n + ' with 2 rows', partialRaw({
    packageCount: n, amountPaid: '1000',
    packages: pkgs([['1000', true], ['1000', false]])
  }));
});

/* Non-finite partial inputs. */
['Infinity', '-Infinity', '1e500'].forEach(function (v) {
  checkPartial('non-finite pkg count="' + v + '"', partialRaw({
    packageCount: v, amountPaid: '3000', packages: pkgs([['1000', true], ['1000', true]])
  }));
  checkPartial('non-finite pkg tpp="' + v + '"', partialRaw({
    packageCount: '2', tpp: v, amountPaid: '3000', packages: pkgs([['1000', true], ['1000', true]])
  }));
  checkPartial('non-finite pkg percent="' + v + '"', partialRaw({
    packageCount: '2', nonRefundPercent: v, amountPaid: '3000', packages: pkgs([['1000', true], ['1000', true]])
  }));
  checkPartial('non-finite pkg paid="' + v + '"', partialRaw({
    packageCount: '2', amountPaid: v, packages: pkgs([['1000', true], ['1000', true]])
  }));
  checkPartial('non-finite pkg price="' + v + '"', partialRaw({
    packageCount: '2', amountPaid: '3000', packages: pkgs([[v, true], ['1000', true]])
  }));
});

/* =====================================================================
 * 3d) MONEY FIELD PARSING  (comma misparsing defect)
 *
 * Every money field on all three tabs, over the full input matrix. These are
 * HTA-vs-port comparisons, so they guarantee the two builds stay in lockstep
 * on the new parsing rules. They do NOT by themselves prove the parsing is
 * CORRECT - both builds shared the bug, so they agreed while both were wrong.
 * The correctness assertions live in the unit invariants in section 4.
 * =================================================================== */

var MONEY_INPUTS = [
  '4,250', '$4,250.00', '3,000', '1,000.50', '$1,234.56', '2500.555',
  '12abc', '.', '-', '$', '', ' 2,500.00 ', '2500', '$2500', '-1,000',
  '1,0,0', '20%', '1e3'
];

/* Payment tab: packagePrice and depositAmount are money. */
MONEY_INPUTS.forEach(function (v) {
  checkPayments('money packagePrice=' + JSON.stringify(v),
    payRaw({ packagePrice: v, depositType: 'amount', depositAmount: '0', firstMatchesDeposit: 'no' }));
  checkPayments('money depositAmount=' + JSON.stringify(v),
    payRaw({ packagePrice: '10000', depositType: 'amount', depositAmount: v, firstMatchesDeposit: 'no' }));
});

/* Refund tab: all three fields are money. */
MONEY_INPUTS.forEach(function (v) {
  checkRefund('money totalCost=' + JSON.stringify(v), { totalCost: v, amountPaid: '5000', tpp: '481' });
  checkRefund('money amountPaid=' + JSON.stringify(v), { totalCost: '6000', amountPaid: v, tpp: '481' });
  checkRefund('money tpp=' + JSON.stringify(v), { totalCost: '6000', amountPaid: '5000', tpp: v });
});

/* Partial tab: already parseMoney, included so a regression there is caught. */
MONEY_INPUTS.forEach(function (v) {
  checkPartial('money partial tpp=' + JSON.stringify(v),
    partialRaw({ packageCount: '2', tpp: v, amountPaid: '3000', packages: pkgs([['1000', true], ['2000', false]]) }));
  checkPartial('money partial amountPaid=' + JSON.stringify(v),
    partialRaw({ packageCount: '2', amountPaid: v, packages: pkgs([['1000', true], ['2000', false]]) }));
  checkPartial('money partial price=' + JSON.stringify(v),
    partialRaw({ packageCount: '2', amountPaid: '3000', packages: pkgs([[v, true], ['2000', false]]) }));
});

/* Percentage fields: not money. Verifies the two builds agree on whatever
   rule percentages use, including junk suffixes and extra decimals. */
var PERCENT_INPUTS = ['20', '33.333', '0', '100', '150abc', '20%', '1,0',
                      '1e2', '.', '-', '', ' 20 ', '-5', '2.5'];
PERCENT_INPUTS.forEach(function (v) {
  checkPayments('percent depositPercent=' + JSON.stringify(v),
    payRaw({ depositType: 'percent', depositPercent: v, firstMatchesDeposit: 'no' }));
  checkPartial('percent nonRefundPercent=' + JSON.stringify(v),
    partialRaw({ packageCount: '2', nonRefundPercent: v, amountPaid: '3000',
                 packages: pkgs([['1000', true], ['2000', false]]) }));
});

/* ---- digit-overflow money: still reaches the non-finite guard ----
   parseMoney rejects "Infinity" and "1e500" outright, so those strings no
   longer reach the isFiniteNumber() guards. A long run of digits is still
   valid money syntax and still overflows to Infinity, so it is now the input
   that keeps those guards load-bearing. Without these scenarios, removing a
   finite guard goes undetected (the mutation gate proved exactly that). */
var OVERFLOW = '9'.repeat(400);
[['price', { packagePrice: OVERFLOW }],
 ['deposit amount', { depositType: 'amount', depositAmount: OVERFLOW }],
 ['deposit percent', { depositType: 'percent', depositPercent: OVERFLOW }]
].forEach(function (c) {
  checkPayments('payments: digit-overflow ' + c[0], payRaw(c[1]));
});
[['total cost', { totalCost: OVERFLOW, amountPaid: '2500', tpp: '481' }],
 ['amount paid', { totalCost: '10000', amountPaid: OVERFLOW, tpp: '481' }],
 ['tpp', { totalCost: '10000', amountPaid: '2500', tpp: OVERFLOW }]
].forEach(function (c) {
  checkRefund('refund: digit-overflow ' + c[0], c[1]);
});
[['amount paid', { amountPaid: OVERFLOW }],
 ['tpp', { tpp: OVERFLOW }],
 ['percent', { nonRefundPercent: OVERFLOW }],
 ['package price', { packages: [{ price: OVERFLOW, selected: true }] }]
].forEach(function (c) {
  checkPartial('partial: digit-overflow ' + c[0], partialRaw(c[1]));
});

/* ---- deposit upper bound: HTA/port parity across the boundary ----
   The boundary differs by path: deposit <= price when Payment 1 does not
   match the deposit, deposit <= price/2 when it does (the yes-path subtracts
   the deposit twice). Both builds must agree on every side of both. */
['no', 'yes'].forEach(function (fm) {
  ['0', '1', '200', '499', '500', '501', '999', '1000', '1001', '5000', '1000000'
  ].forEach(function (dep) {
    checkPayments('payments: deposit $' + dep + ' firstMatches=' + fm,
      payRaw({ packagePrice: '1000', depositType: 'amount', depositAmount: dep,
               firstMatchesDeposit: fm }));
  });
  ['0', '20', '49.5', '50', '50.5', '51', '99', '100', '101', '150', '1000'
  ].forEach(function (pct) {
    checkPayments('payments: deposit ' + pct + '% firstMatches=' + fm,
      payRaw({ packagePrice: '1000', depositType: 'percent', depositPercent: pct,
               firstMatchesDeposit: fm }));
  });
  /* A zero-price package: the bound must not divide by it or reject 0%. */
  ['0', '1'].forEach(function (dep) {
    checkPayments('payments: zero price, deposit $' + dep + ' fm=' + fm,
      payRaw({ packagePrice: '0', depositType: 'amount', depositAmount: dep,
               firstMatchesDeposit: fm }));
  });
  /* One payment, deposit == price: the degenerate schedule. */
  checkPayments('payments: 1 payment, deposit == price, fm=' + fm,
    payRaw({ packagePrice: '1000', depositType: 'amount', depositAmount: '1000',
             totalPayments: '1', firstMatchesDeposit: fm }));
  /* The bound must be reported only after the clamp, like every other
     post-clamp error, so the field still corrects to 120. */
  checkPayments('payments: over-cap count + deposit over price, fm=' + fm,
    payRaw({ packagePrice: '1000', depositType: 'amount', depositAmount: '5000',
             totalPayments: '999999999', firstMatchesDeposit: fm }));
});

/* ---- Total Package Price reconciliation: HTA/port parity ---- */
[['exact', '6000.00'], ['one cent over', '6000.01'], ['one cent under', '5999.99'],
 ['blank', ''], ['commas', '$6,000.00'], ['wildly wrong', '99999.00'],
 ['zero', '0'], ['junk', '12abc'], ['negative', '-6000.00']
].forEach(function (c) {
  checkPartial('partial: total package price ' + c[0], partialRaw({
    packageCount: '3', totalPackagePrice: c[1], amountPaid: '5000',
    packages: pkgs([['1000.00', true], ['2000.00', true], ['3000.00', true]])
  }));
});
/* Float-fragile sums that must reconcile in cents. */
checkPartial('partial: float-fragile sum reconciles', partialRaw({
  packageCount: '3', totalPackagePrice: '6000.60', amountPaid: '5000',
  packages: pkgs([['1000.10', true], ['2000.20', true], ['3000.30', true]])
}));
checkPartial('partial: 0.10 + 0.20 reconciles with 0.30', partialRaw({
  packageCount: '2', totalPackagePrice: '0.30', amountPaid: '0',
  packages: pkgs([['0.10', true], ['0.20', true]])
}));
/* A blank row short-changes the sum. */
checkPartial('partial: blank row breaks reconciliation', partialRaw({
  packageCount: '3', totalPackagePrice: '6000.00', amountPaid: '5000',
  packages: [{ price: '1000.00', selected: true }, undefined,
             { price: '3000.00', selected: true }]
}));
/* Mismatch combined with an over-cap count: clamp must still write back. */
checkPartial('partial: mismatch + over-cap count', partialRaw({
  packageCount: '999999999', totalPackagePrice: '9999.00', amountPaid: '100',
  packages: pkgs([['1000.00', true], ['2000.00', true], ['3000.00', true]])
}));
/* Amount Paid below / equal / above the package total, all reconciled. */
[['below', '2500'], ['equal', '6000.00'], ['above', '7000.00']].forEach(function (c) {
  checkPartial('partial: amount paid ' + c[0] + ' package total', partialRaw({
    packageCount: '3', totalPackagePrice: '6000.00', amountPaid: c[1],
    packages: pkgs([['1000.00', true], ['2000.00', true], ['3000.00', true]])
  }));
});

/* =====================================================================
 * 4) UNIT-LEVEL INVARIANTS (independent of the HTA comparison)
 * =================================================================== */

var unitPassed = 0;
function unit(name, fn) {
  try {
    fn();
    unitPassed++;
    passed++;
  } catch (e) {
    failed++;
    failures.push({ kind: 'unit', name: name, mismatches: [{ field: 'assert', hta: 'pass', port: e.message }] });
  }
}

/* Schedule must always sum to the balance exactly, in cents. */
unit('schedule sums to balance (cents exact)', function () {
  var balances = [2500, 1000, 999.99, 0.01, 1234.56, 4923, 9999.99, 0.07, 333.33];
  var counts = [1, 2, 3, 4, 5, 6, 7, 9, 11, 13, 17, 23];
  balances.forEach(function (b) {
    counts.forEach(function (n) {
      var s = TCSCalc.buildFinalAdjustedSchedule(b, n);
      var sumCents = s.payments.reduce(function (acc, p) { return acc + TCSCalc.moneyToCents(p); }, 0);
      assert.strictEqual(sumCents, TCSCalc.moneyToCents(b),
        'balance ' + b + ' over ' + n + ' payments summed to ' + sumCents);
    });
  });
});

unit('schedule length equals payment count', function () {
  [1, 2, 6, 12, 36].forEach(function (n) {
    assert.strictEqual(TCSCalc.buildFinalAdjustedSchedule(1000, n).payments.length, n);
  });
});

unit('zero payment count yields empty schedule', function () {
  var s = TCSCalc.buildFinalAdjustedSchedule(1000, 0);
  assert.strictEqual(s.payments.length, 0);
  assert.strictEqual(s.regular, 0);
});

unit('refund never negative', function () {
  [['2500', '0', '481'], ['2500', '100', '5000'], ['0', '0', '0']].forEach(function (c) {
    var r = TCSCalc.computeRefund({ totalCost: c[0], amountPaid: c[1], tpp: c[2] }, new Date(sandbox.frozenMs));
    assert.ok(r.ok && r.refund >= 0, 'refund negative for ' + c.join('/'));
  });
});

unit('partial refunds never negative', function () {
  var r = TCSCalc.computePartialRefund(partialRaw({
    packageCount: '3', amountPaid: '1443',
    packages: pkgs([['5000', true], ['5000', true], ['5000', true]])
  }));
  assert.ok(r.ok, 'expected ok, got: ' + r.error);
  r.packages.forEach(function (p) { assert.ok(p.refund >= 0, 'negative refund'); });
});

unit('equal prices produce equal allocations', function () {
  var r = TCSCalc.computePartialRefund(partialRaw({
    packageCount: '4', amountPaid: '7000',
    packages: pkgs([['2500', true], ['2500', true], ['2500', true], ['2500', true]])
  }));
  assert.ok(r.ok, 'expected ok, got: ' + r.error);
  var first = r.packages[0];
  r.packages.forEach(function (p) {
    assert.strictEqual(p.allocatedPaid, first.allocatedPaid, 'allocation differs for equal prices');
    assert.strictEqual(p.refund, first.refund, 'refund differs for equal prices');
  });
});

unit('refund formula matches policy statement', function () {
  var r = TCSCalc.computeRefund({ totalCost: '2500', amountPaid: '2000', tpp: '481' }, new Date(sandbox.frozenMs));
  assert.strictEqual(r.twentyPercent, 500);
  assert.strictEqual(r.nonRefundable, 981);
  assert.strictEqual(r.refund, 1019);
});

unit('parseMoney strictness', function () {
  assert.ok(isNaN(TCSCalc.parseMoney('1000.123')), '3 decimals should reject');
  assert.ok(isNaN(TCSCalc.parseMoney('1e3')), 'exponent should reject');
  assert.ok(isNaN(TCSCalc.parseMoney('')), 'empty should reject');
  assert.strictEqual(TCSCalc.parseMoney('$4,923.00'), 4923);
  assert.strictEqual(TCSCalc.parseMoney('4923'), 4923);
});

/* ---- bounds invariants (the QA blocker) ---- */

unit('payment schedule never exceeds MAX_PAYMENTS', function () {
  [121, 500, 100000, 999999999, 2147483647].forEach(function (n) {
    var s = TCSCalc.buildFinalAdjustedSchedule(2500, n);
    assert.ok(s.payments.length <= TCSCalc.MAX_PAYMENTS,
      n + ' produced ' + s.payments.length + ' payments');
  });
});

unit('buildFinalAdjustedSchedule terminates on non-finite counts', function () {
  [Infinity, -Infinity, NaN, undefined, null, '120'].forEach(function (n) {
    var s = TCSCalc.buildFinalAdjustedSchedule(1000, n);
    assert.ok(Array.isArray(s.payments), 'no array for ' + String(n));
    assert.ok(s.payments.length <= TCSCalc.MAX_PAYMENTS, 'unbounded for ' + String(n));
  });
});

unit('buildFinalAdjustedSchedule tolerates non-finite balance', function () {
  [Infinity, -Infinity, NaN].forEach(function (b) {
    var s = TCSCalc.buildFinalAdjustedSchedule(b, 6);
    s.payments.forEach(function (p) {
      assert.ok(isFinite(p), 'non-finite payment produced for balance ' + String(b));
    });
  });
});

unit('clamped schedule still sums to the balance exactly', function () {
  [2500, 1000.01, 999.99, 0.07, 1234.56].forEach(function (b) {
    var s = TCSCalc.buildFinalAdjustedSchedule(b, 999999);
    var sumCents = s.payments.reduce(function (acc, p) { return acc + TCSCalc.moneyToCents(p); }, 0);
    assert.strictEqual(sumCents, TCSCalc.moneyToCents(b), 'clamped schedule drifted for ' + b);
    assert.strictEqual(s.payments.length, TCSCalc.MAX_PAYMENTS);
  });
});

unit('non-finite money input is rejected, never rendered', function () {
  ['Infinity', '-Infinity', '1e500'].forEach(function (v) {
    var p = TCSCalc.computePayments({
      packagePrice: v, depositType: 'percent', depositPercent: '20',
      depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'no'
    });
    assert.strictEqual(p.ok, false, 'price ' + v + ' was accepted');

    var r = TCSCalc.computeRefund({ totalCost: v, amountPaid: '2000', tpp: '481' }, new Date(sandbox.frozenMs));
    assert.strictEqual(r.ok, false, 'refund cost ' + v + ' was accepted');
  });
});

/* THE OTHER DIRECTION, AND WHY IT CANNOT BE TESTED AS AN ERROR.
   Measurement showed 148 computePartialRefund calls across the suite: 139
   with rows == count, 9 with rows < count, and NONE with rows > count. That
   looked like a coverage gap, but probing the engine showed it is not
   testable: computePartialRefund scans `for (i = 1; i <= count; i++)` over
   the entries, mirroring the HTA's scan over the generated inputs, so entries
   beyond the typed count are NEVER READ and prices.length can never exceed
   count. The HTA truncates identically - verified by rendering both builds
   with 3 priced rows and a count of 2: each reads exactly 2 and renders
   Package 1 and Package 2 only.

   So `prices.length !== count` and `prices.length > count` are the same
   predicate in every reachable state. The mutant built on that difference was
   an EQUIVALENT MUTANT and has been removed rather than given contrived
   coverage; inventing a scenario to make it bite would have tested the test,
   not the product.

   What IS worth pinning is the truncation contract itself, since it is the
   reason the guard only ever fires in one direction, and it is a silent
   data-loss path: a row the operator priced is discarded. These assert the
   observed behaviour in both builds so a future change to the scan bound
   cannot pass unnoticed. */
unit('entries beyond the typed count are not read', function () {
  var r = TCSCalc.computePartialRefund({
    packageCount: '2', tpp: '481', amountPaid: '1000',
    totalPackagePrice: '2000',
    packages: [{ price: '1000', selected: true },
               { price: '1000', selected: true },
               { price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, true, 'count 2 with 3 priced rows should compute from 2');
  assert.strictEqual(r.packages.length, 2,
    'the third row must not be read: prices.length cannot exceed count');
});

unit('the discarded row does not reach the reconciliation sum', function () {
  /* Proof that truncation happens BEFORE reconciliation: a total matching all
     three rows is rejected against the two that were actually read. This is
     the user-visible consequence of the scan bound. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '2', tpp: '481', amountPaid: '1000',
    totalPackagePrice: '3000',
    packages: [{ price: '1000', selected: true },
               { price: '1000', selected: true },
               { price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, false, 'a total covering the unread row must not reconcile');
  assert.ok(/add up to \$2000\.00 but Total Package Price is \$3000\.00/.test(r.error || ''),
    'expected reconciliation against the TWO rows read, got: ' + r.error);
});

unit('a single priced row under a higher count still errors in the singular', function () {
  /* The guard's singular wording, in the direction that IS reachable. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '3', tpp: '481', amountPaid: '1000',
    totalPackagePrice: '1000',
    packages: [{ price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, false, 'count 3 with 1 priced row must not compute');
  assert.ok(/but 1 package price row is shown\./.test(r.error || ''),
    'expected the SINGULAR row wording, got: ' + r.error);
});

unit('partial refund clamps package count in the calculation', function () {
  /* The clamp must still be APPLIED and REPORTED inside the calculation.
     This used to assert ok:true, which enshrined the phantom-TPP bug: a count
     of 50,000,000 clamps to MAX_PACKAGES and, with only 2 priced rows, billed
     481 x 50 = $24,050 of TPP for 2 packages and still rendered a result.
     The clamp contract is unchanged (count clamped, clampedPackageCount
     reported); what changed is that the count/rows desync is now an error
     instead of a silent under-refund. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '50000000', tpp: '481', nonRefundPercent: '20', amountPaid: '1000',
    totalPackagePrice: '2000',
    packages: [{ price: '1000', selected: true }, { price: '1000', selected: false }]
  });
  assert.strictEqual(r.ok, false, 'clamped count with 2 priced rows must not compute');
  assert.ok(
    new RegExp('Number of Packages is ' + TCSCalc.MAX_PACKAGES + ' but 2 package price rows').test(r.error || ''),
    'expected the count/rows error, got: ' + r.error);
  /* clampedPackageCount is the UI contract app.js writes back from; `count`
     is only carried on success returns. */
  assert.strictEqual(r.clampedPackageCount, TCSCalc.MAX_PACKAGES,
    'clamp was not reported on the count/rows error path');
});

unit('clamp is reported on error returns, not only success', function () {
  /* The round-2 blocker: calc.js must report the clamp even when it fails,
     so app.js can write the field before its !ok guard.
     NOTE: the deposit must be genuinely invalid. '$2500' used to be an error
     here only because the old parseFloat rejected it; parseMoney now accepts
     it, so 'abc' is used instead. */
  var p = TCSCalc.computePayments({
    packagePrice: '2500', depositType: 'amount', depositAmount: 'abc',
    depositPercent: '20', totalPayments: '999.99', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false, 'expected a deposit error');
  assert.strictEqual(p.clampedPaymentCount, TCSCalc.MAX_PAYMENTS,
    'clamp not reported on a post-clamp error path');

  var r = TCSCalc.computePartialRefund({
    packageCount: '51', tpp: '481', nonRefundPercent: '999.99', amountPaid: '-0.01',
    totalPackagePrice: '1000',
    packages: [{ price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, false, 'expected a validation error');
  assert.strictEqual(r.clampedPackageCount, TCSCalc.MAX_PACKAGES,
    'clamp not reported on a post-clamp error path');
});

unit('pre-clamp rejections report no clamp', function () {
  /* A negative price is rejected before the clamp runs, so the field must be
     left as typed - the HTA behaves the same way. */
  var p = TCSCalc.computePayments({
    packagePrice: '-1', depositType: 'percent', depositPercent: '20',
    depositAmount: '500', totalPayments: '999999999', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false);
  assert.strictEqual(p.clampedPaymentCount, null,
    'reported a clamp that the HTA never applied');

  var r = TCSCalc.computePartialRefund({
    packageCount: '51', tpp: '481', nonRefundPercent: '20', amountPaid: '',
    packages: [{ price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.clampedPackageCount, null,
    'reported a clamp that the HTA never applied');
});

/* ---- money parsing correctness (the comma misparsing defect) ----
   These assert what the code SHOULD do, so they fail while parseFloat is
   still in use on money fields. Parity scenarios cannot catch this defect:
   both builds shared it, so they agreed while both were wrong. */

unit('comma-formatted money is parsed, not truncated', function () {
  /* The headline defect: parseFloat('4,250') === 4, silently. */
  var p = TCSCalc.computePayments({
    packagePrice: '4,250', depositType: 'amount', depositAmount: '0',
    depositPercent: '20', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, true, 'comma price rejected: ' + p.error);
  assert.strictEqual(p.remainder, 4250,
    "'4,250' must parse as 4250, got " + p.remainder);

  /* '$4,250.00' was rejected outright before. */
  var q = TCSCalc.computePayments({
    packagePrice: '$4,250.00', depositType: 'amount', depositAmount: '0',
    depositPercent: '20', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(q.ok, true, "'$4,250.00' rejected: " + q.error);
  assert.strictEqual(q.remainder, 4250);
});

unit('comma-formatted money in the refund calculator', function () {
  /* '3,000' used to parse as 3, producing a $0.00 refund. */
  var r = TCSCalc.computeRefund(
    { totalCost: '3,000', amountPaid: '2,500', tpp: '481' }, new Date(sandbox.frozenMs));
  assert.strictEqual(r.ok, true, 'comma refund inputs rejected: ' + r.error);
  /* 2500 - (481 + 20% of 3000) = 2500 - 1081 = 1419 */
  assert.strictEqual(r.refund, 1419,
    'expected 1419 from comma-formatted inputs, got ' + r.refund);

  var s = TCSCalc.computeRefund(
    { totalCost: '$3,000.00', amountPaid: '$2,500.00', tpp: '$481.00' }, new Date(sandbox.frozenMs));
  assert.strictEqual(s.ok, true, 'currency-formatted refund inputs rejected: ' + s.error);
  assert.strictEqual(s.refund, 1419);
});

unit('comma-formatted deposit amount', function () {
  var p = TCSCalc.computePayments({
    packagePrice: '10,000', depositType: 'amount', depositAmount: '1,500',
    depositPercent: '20', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, true, 'comma deposit rejected: ' + p.error);
  assert.strictEqual(p.deposit, 1500, "'1,500' must parse as 1500, got " + p.deposit);
  assert.strictEqual(p.remainder, 8500);
});

unit('junk money input is rejected, not silently truncated', function () {
  /* parseFloat('12abc') === 12. A money field must refuse it.
     NOTE: '1,0,0' is deliberately NOT in this list. parseMoney strips all
     commas before validating, so it does not verify thousands grouping and
     '1,0,0' parses as 100. That is pre-existing behaviour which was already
     live on the Partial Refunds tab before this change; unifying the parser
     spreads it to the other two tabs rather than introducing it. Flagged in
     the README rather than silently changed, because tightening it is a
     separate decision about what staff are allowed to type. */
  [['packagePrice', '12abc'], ['packagePrice', '.'], ['packagePrice', '-'],
   ['packagePrice', '$'], ['packagePrice', '20%'], ['packagePrice', 'abc']
  ].forEach(function (c) {
    var raw = {
      packagePrice: '2500', depositType: 'amount', depositAmount: '0',
      depositPercent: '20', totalPayments: '4', firstMatchesDeposit: 'no'
    };
    raw[c[0]] = c[1];
    var p = TCSCalc.computePayments(raw);
    assert.strictEqual(p.ok, false,
      JSON.stringify(c[1]) + ' was accepted as money (parsed silently)');
  });

  ['12abc', '$', '-', '.', '20%'].forEach(function (v) {
    var r = TCSCalc.computeRefund(
      { totalCost: v, amountPaid: '2500', tpp: '481' }, new Date(sandbox.frozenMs));
    assert.strictEqual(r.ok, false, 'refund accepted junk cost ' + JSON.stringify(v));
  });
});

unit('money fields use one shared parser across all three tabs', function () {
  /* Same string must mean the same number everywhere. Before the fix the
     Payment/Refund tabs used parseFloat and the Partial tab parseMoney, so
     '2,500' meant 2 on two tabs and 2500 on the third.
     Each tab is driven so the field under test is the ONLY contributor to
     the number being asserted. */
  ['2,500', '$2,500.00', '2500', '2500.50'].forEach(function (v) {
    var expected = TCSCalc.parseMoney(v);

    /* Payment: price with a zero deposit -> remainder is the parsed price. */
    var pay = TCSCalc.computePayments({
      packagePrice: v, depositType: 'amount', depositAmount: '0',
      depositPercent: '20', totalPayments: '1', firstMatchesDeposit: 'no'
    });
    assert.strictEqual(pay.ok, true, 'payment rejected ' + v);
    assert.strictEqual(pay.remainder, expected, 'payment differs for ' + v);

    /* Refund: zero cost and zero TPP -> refund is the parsed amount paid. */
    var ref = TCSCalc.computeRefund(
      { totalCost: '0', amountPaid: v, tpp: '0' }, new Date(sandbox.frozenMs));
    assert.strictEqual(ref.ok, true, 'refund rejected ' + v);
    assert.strictEqual(ref.refund, expected, 'refund differs for ' + v);

    /* Partial: zero TPP -> the one selected package's allocated paid equals
       the parsed amount, when the package is the only one. Asserted on
       allocatedPaid, which is what this fixture's comment always described:
       the old `nonRefundPercent: '0'` trick for making refund equal the
       parsed amount no longer exists now the 20% rate is fixed policy. */
    var par = TCSCalc.computePartialRefund({
      packageCount: '1', tpp: '0', amountPaid: v,
      totalPackagePrice: '100000',
      packages: [{ price: '100000', selected: true }]
    });
    assert.strictEqual(par.ok, true, 'partial rejected ' + v);
    assert.strictEqual(par.packages[0].allocatedPaid, expected, 'partial differs for ' + v);
  });
});

unit('three-decimal money is rejected (documented strictness)', function () {
  /* Deliberate behaviour change: parseFloat accepted 2500.555, parseMoney
     does not. A money field has at most 2 decimals; silently rounding a
     third would hide a typo in a dollar figure. */
  var p = TCSCalc.computePayments({
    packagePrice: '2500.555', depositType: 'amount', depositAmount: '0',
    depositPercent: '20', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false, '2500.555 should be rejected on a money field');
});

unit('percentage fields reject junk but allow >2 decimals', function () {
  /* Percentages are not money: no $, no thousands separator, and more than
     two decimals is legitimate (33.333%). But junk must not parse. */
  var ok = TCSCalc.computePayments({
    packagePrice: '2500', depositType: 'percent', depositPercent: '33.333',
    depositAmount: '0', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(ok.ok, true, '33.333% should be accepted: ' + ok.error);

  ['150abc', '20%', '1,0', '1e2', 'abc'].forEach(function (v) {
    var p = TCSCalc.computePayments({
      packagePrice: '2500', depositType: 'percent', depositPercent: v,
      depositAmount: '0', totalPayments: '4', firstMatchesDeposit: 'no'
    });
    assert.strictEqual(p.ok, false,
      'percentage accepted junk ' + JSON.stringify(v) + ' (parsed silently)');
  });
});

unit('parsePercent is exported and shared by both percentage fields', function () {
  assert.strictEqual(typeof TCSCalc.parsePercent, 'function', 'parsePercent not exported');
  assert.strictEqual(TCSCalc.parsePercent('33.333'), 33.333);
  assert.strictEqual(TCSCalc.parsePercent('20'), 20);
  assert.ok(isNaN(TCSCalc.parsePercent('150abc')), '150abc should be NaN');
  assert.ok(isNaN(TCSCalc.parsePercent('1,0')), '1,0 should be NaN');
  assert.ok(isNaN(TCSCalc.parsePercent('')), 'empty should be NaN');

  /* The DEPOSIT percentage must use the same rule. The partial tab no longer
     has a percentage input at all - the 20% rate is fixed policy - so a junk
     `nonRefundPercent` is now correctly IGNORED there rather than rejected.
     That is asserted by 'the non-refundable rate is fixed at 20%'. */
  var p = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '150abc',
    depositAmount: '0', totalPayments: '4', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false, 'deposit accepted junk percentage');
});

/* ---- deposit upper bound (defect 2) ----
   These assert what the code SHOULD do, so they fail while no upper bound
   exists. Parity scenarios cannot catch this either: both builds share the
   defect, so they agree while both produce negative schedules. */

unit('deposit above the package price is rejected (dollar mode)', function () {
  var p = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'amount', depositAmount: '5000',
    depositPercent: '20', totalPayments: '6', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false, '$5000 deposit on a $1000 package was accepted');
  assert.ok(/more than the package price/i.test(p.error || ''),
    'unexpected message: ' + p.error);
});

unit('deposit above the package price is rejected (percent mode)', function () {
  /* The bound is on the COMPUTED amount, so 150% is caught by the same rule
     rather than needing a separate pct > 100 check. */
  var p = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '150',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, false, '150% deposit was accepted');
  assert.ok(/more than 100%|more than the package price/i.test(p.error || ''),
    'unexpected message: ' + p.error);
});

unit('deposit exactly equal to the package price is legal', function () {
  /* Paying in full up front is real. Balance zero, no negative payments. */
  var p = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'amount', depositAmount: '1000',
    depositPercent: '20', totalPayments: '6', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(p.ok, true, 'deposit == price rejected: ' + p.error);
  assert.strictEqual(p.remainder, 0, 'expected a zero balance, got ' + p.remainder);
  p.schedule.payments.forEach(function (v) {
    assert.ok(v >= 0, 'negative payment in a paid-in-full schedule: ' + v);
  });

  /* 100% is the same thing expressed as a percentage. */
  var q = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '100',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(q.ok, true, '100% deposit rejected: ' + q.error);
  assert.strictEqual(q.remainder, 0);
});

unit('Payment 1 matching the deposit needs its own guard at half the price', function () {
  /* [HTA 514-520] the yes-path subtracts the deposit TWICE - once as the
     deposit, once as Payment 1 - so bounding deposit <= price is NOT enough.
     Break-even is deposit <= price/2. */
  var over = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'amount', depositAmount: '501',
    depositPercent: '20', totalPayments: '6', firstMatchesDeposit: 'yes'
  });
  assert.strictEqual(over.ok, false,
    '$501 deposit with Payment 1 matching on a $1000 package was accepted');
  assert.ok(/half the package price/i.test(over.error || ''),
    'unexpected message: ' + over.error);

  /* Exactly half is the boundary and must stay legal. */
  var at = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'amount', depositAmount: '500',
    depositPercent: '20', totalPayments: '6', firstMatchesDeposit: 'yes'
  });
  assert.strictEqual(at.ok, true, 'exactly half rejected: ' + at.error);
  assert.strictEqual(at.remainder, 0);

  /* 50% with Payment 1 matching: same boundary, expressed as a percentage. */
  var pct50 = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '50',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'yes'
  });
  assert.strictEqual(pct50.ok, true, '50% with Payment 1 matching rejected: ' + pct50.error);

  /* 51% must fail on the yes-path but remain fine on the no-path. */
  var pct51yes = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '51',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'yes'
  });
  assert.strictEqual(pct51yes.ok, false, '51% with Payment 1 matching was accepted');
  var pct51no = TCSCalc.computePayments({
    packagePrice: '1000', depositType: 'percent', depositPercent: '51',
    depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'no'
  });
  assert.strictEqual(pct51no.ok, true, '51% without Payment 1 matching rejected: ' + pct51no.error);

  /* 100% and deposit == price must fail on the yes-path: paying twice. */
  ['100'].forEach(function (v) {
    var r = TCSCalc.computePayments({
      packagePrice: '1000', depositType: 'percent', depositPercent: v,
      depositAmount: '500', totalPayments: '6', firstMatchesDeposit: 'yes'
    });
    assert.strictEqual(r.ok, false, v + '% with Payment 1 matching was accepted');
  });
});

unit('no schedule anywhere contains a negative payment', function () {
  /* The property the bound exists to guarantee. Sweep the whole space. */
  ['0', '1', '200', '499', '500', '501', '999', '1000', '1001', '5000'].forEach(function (dep) {
    ['no', 'yes'].forEach(function (fm) {
      var p = TCSCalc.computePayments({
        packagePrice: '1000', depositType: 'amount', depositAmount: dep,
        depositPercent: '20', totalPayments: '6', firstMatchesDeposit: fm
      });
      if (!p.ok) return;
      assert.ok(p.remainder >= 0,
        'negative balance accepted: deposit=' + dep + ' firstMatches=' + fm +
        ' remainder=' + p.remainder);
      (p.schedule ? p.schedule.payments : []).forEach(function (v) {
        assert.ok(v >= 0, 'negative payment: deposit=' + dep + ' firstMatches=' + fm + ' -> ' + v);
      });
    });
  });
  ['0', '20', '50', '51', '100', '150'].forEach(function (pct) {
    ['no', 'yes'].forEach(function (fm) {
      var p = TCSCalc.computePayments({
        packagePrice: '1000', depositType: 'percent', depositPercent: pct,
        depositAmount: '500', totalPayments: '6', firstMatchesDeposit: fm
      });
      if (!p.ok) return;
      assert.ok(p.remainder >= 0,
        'negative balance accepted: pct=' + pct + ' firstMatches=' + fm);
      (p.schedule ? p.schedule.payments : []).forEach(function (v) {
        assert.ok(v >= 0, 'negative payment: pct=' + pct + ' firstMatches=' + fm + ' -> ' + v);
      });
    });
  });
});

/* ---- Total Package Price reconciliation (partial tab) ----
   Assert the intended behaviour, so these fail until the rule exists. */

unit('package prices must reconcile with the typed Total Package Price', function () {
  function run(total, rows, extra) {
    var raw = {
      packageCount: String(rows.length), tpp: '481', nonRefundPercent: '20',
      totalPackagePrice: total, amountPaid: '5000',
      packages: rows.map(function (p) {
        return p === null ? undefined : { price: p, selected: true };
      })
    };
    Object.keys(extra || {}).forEach(function (k) { raw[k] = extra[k]; });
    return TCSCalc.computePartialRefund(raw);
  }

  /* Exact match passes. */
  var ok = run('6000.00', ['1000.00', '2000.00', '3000.00']);
  assert.strictEqual(ok.ok, true, 'exact reconciliation rejected: ' + ok.error);
  assert.strictEqual(ok.totalPackagePrice, 6000);

  /* One cent over and one cent under must both fail. */
  var over = run('6000.01', ['1000.00', '2000.00', '3000.00']);
  assert.strictEqual(over.ok, false, 'one cent over was accepted');
  assert.ok(/add up to/i.test(over.error || ''), 'unexpected message: ' + over.error);
  assert.ok(/\$6,?000\.00/.test(over.error) && /\$6,?000\.01/.test(over.error),
    'message must show BOTH figures, got: ' + over.error);

  var under = run('5999.99', ['1000.00', '2000.00', '3000.00']);
  assert.strictEqual(under.ok, false, 'one cent under was accepted');

  /* Values that are exact at 2dp but awkward in binary floating point.
     1000.10 + 2000.20 + 3000.30 === 6000.599999999999 as a float, so a
     float comparison against 6000.60 produces a phantom mismatch. */
  var floaty = run('6000.60', ['1000.10', '2000.20', '3000.30']);
  assert.strictEqual(floaty.ok, true,
    'float-fragile sum rejected (compare in cents, not floats): ' + floaty.error);

  var floaty2 = TCSCalc.computePartialRefund({
    packageCount: '2', tpp: '0', nonRefundPercent: '20',
    totalPackagePrice: '0.30', amountPaid: '0.30',
    packages: [{ price: '0.10', selected: true }, { price: '0.20', selected: true }]
  });
  assert.strictEqual(floaty2.ok, true, '0.10 + 0.20 must reconcile with 0.30: ' + floaty2.error);

  /* A blank row makes the sum short, so it must not reconcile. */
  var blank = run('6000.00', ['1000.00', null, '3000.00']);
  assert.strictEqual(blank.ok, false, 'a missing package row still reconciled');
  assert.ok(/blank|missing|every package/i.test(blank.error || ''),
    'message should hint a row may be blank, got: ' + blank.error);

  /* Commas and a dollar sign are accepted, like every other money field. */
  var commas = run('$6,000.00', ['1000.00', '2000.00', '3000.00']);
  assert.strictEqual(commas.ok, true, 'currency-formatted total rejected: ' + commas.error);

  /* A blank total belongs in the existing "please complete..." early check. */
  var blankTotal = run('', ['1000.00', '2000.00', '3000.00']);
  assert.strictEqual(blankTotal.ok, false, 'blank total was accepted');
  assert.ok(/please complete/i.test(blankTotal.error || ''),
    'blank total should use the existing early message, got: ' + blankTotal.error);
  assert.strictEqual(blankTotal.clampedPackageCount, null,
    'blank total is an early failure and must not report a clamp');
});

unit('reconciliation error still writes back the package-count clamp', function () {
  /* The mismatch is a failAfterClamp return: an over-cap count must still be
     corrected on screen, per the clamp-reporting contract. */
  var rows = [];
  for (var i = 0; i < 3; i++) rows.push({ price: '1000.00', selected: true });
  var res = TCSCalc.computePartialRefund({
    packageCount: '999999999', tpp: '481', nonRefundPercent: '20',
    totalPackagePrice: '9999.00', amountPaid: '100', packages: rows
  });
  assert.strictEqual(res.ok, false, 'mismatch was accepted');
  assert.ok(/add up to/i.test(res.error || ''), 'expected the mismatch error, got: ' + res.error);
  assert.strictEqual(res.clampedPackageCount, TCSCalc.MAX_PACKAGES,
    'clamp was not reported on the reconciliation error path');
});

unit('partial payment keeps working once the total is reconciled', function () {
  /* Amount Paid below / equal to / above the Total Package Price. Partial
     payment is the normal case on this tab and must not be constrained by
     the new field. */
  function run(paid) {
    return TCSCalc.computePartialRefund({
      packageCount: '3', tpp: '481', nonRefundPercent: '20',
      totalPackagePrice: '6000.00', amountPaid: paid,
      packages: [{ price: '1000.00', selected: true },
                 { price: '2000.00', selected: true },
                 { price: '3000.00', selected: true }]
    });
  }
  var less = run('2500');
  assert.strictEqual(less.ok, true, 'paid < total package price rejected: ' + less.error);
  var equal = run('6000.00');
  assert.strictEqual(equal.ok, true, 'paid == total package price rejected: ' + equal.error);
  /* Above the package total but still within trip value (prices + TPP). */
  var more = run('7000.00');
  assert.strictEqual(more.ok, true, 'paid > total package price rejected: ' + more.error);
  /* Still bounded by the existing trip-value check. */
  var tooMuch = run('999999');
  assert.strictEqual(tooMuch.ok, false, 'overpay check was lost');
  assert.ok(/total trip value/i.test(tooMuch.error || ''), 'wrong error: ' + tooMuch.error);
});

unit('a package count above the number of priced rows is rejected', function () {
  /* Number of Packages drives totalTpp (tppEach * count) but the price scan
     SKIPS rows that do not exist, so a count larger than the rendered rows
     bills phantom TPP that no row ever reconciles against. The result is a
     silent under-refund, with no error shown.

     Repro: 3 priced rows totalling $6000 reconcile fine, but count=5 adds
     2 x $481 of phantom TPP, inflating the non-refundable base and cutting
     the refund by $962 with no warning.

     The count and the priced rows must agree before any money is computed. */
  function run(count, rowCount) {
    var rows = [];
    for (var i = 0; i < rowCount; i++) {
      rows.push({ price: i === 0 ? '1000.00' : (i === 1 ? '2000.00' : '3000.00'), selected: true });
    }
    return TCSCalc.computePartialRefund({
      packageCount: String(count), tpp: '481', nonRefundPercent: '20',
      totalPackagePrice: '6000.00', amountPaid: '7000', packages: rows
    });
  }

  var truthful = run(3, 3);
  assert.strictEqual(truthful.ok, true, 'matching count and rows rejected: ' + truthful.error);

  var desynced = run(5, 3);
  assert.strictEqual(desynced.ok, false,
    'count=5 with 3 priced rows was ACCEPTED - phantom TPP silently under-refunds');
  assert.ok(/number of packages|package count/i.test(desynced.error || ''),
    'error should name the package count, got: ' + desynced.error);

  /* The phantom TPP must never reach the arithmetic. */
  assert.notStrictEqual(desynced.totalTpp, 2405,
    'phantom TPP for 2 non-existent packages was still computed');
});

unit('the typed total does not drive the allocation', function () {
  /* The rows stay authoritative. Because the two must match to get past
     validation, the result is identical either way - this pins that the
     allocation was not re-plumbed to read the typed field. */
  var res = TCSCalc.computePartialRefund({
    packageCount: '3', tpp: '0', nonRefundPercent: '0',
    totalPackagePrice: '6000.00', amountPaid: '6000.00',
    packages: [{ price: '1000.00', selected: true },
               { price: '2000.00', selected: true },
               { price: '3000.00', selected: true }]
  });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.totalPackagePrice, 6000);
  assert.strictEqual(res.packages[0].allocatedPaid, 1000);
  assert.strictEqual(res.packages[1].allocatedPaid, 2000);
  assert.strictEqual(res.packages[2].allocatedPaid, 3000);
});

unit('PARTIAL_DEFAULTS carries the new field', function () {
  assert.strictEqual(TCSCalc.PARTIAL_DEFAULTS.totalPackagePrice, '',
    'Clear must reset Total Package Price');
});

/* ---- per-package TPP eligibility (item 3) ----
   TPP is purchased per package. A package WITHOUT TPP is not refundable at
   all: it stays on the receipt showing $0.00 for tracking, but pays nothing.
   Written to assert the intended behaviour, so these fail until it exists.

   Amount Paid means everything the customer paid INCLUDING TPP. That
   distinction is what made the first specification of this feature look
   self-contradictory, and it is why the field hints below are tested too. */

function partialTpp(prices, tppEach, hadTpp, paid, selected) {
  return TCSCalc.computePartialRefund({
    packageCount: String(prices.length),
    tpp: String(tppEach),
    totalPackagePrice: prices.reduce(function (a, b) { return a + b; }, 0).toFixed(2),
    amountPaid: String(paid),
    packages: prices.map(function (p, i) {
      return {
        price: String(p),
        selected: selected ? !!selected[i] : true,
        hadTpp: hadTpp[i]
      };
    })
  });
}

unit('acceptance case 1: all three packages carry TPP', function () {
  /* 3 x $1000, TPP $200 on all three, paid $3600 = $3000 + $600 TPP. */
  var r = partialTpp([1000, 1000, 1000], 200, [true, true, true], 3600);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.totalTpp, 600, 'totalTpp must be tppEach x 3');
  assert.strictEqual(r.tripValue, 3600);
  assert.strictEqual(r.packages[0].refund, 800);
  assert.strictEqual(r.packages[1].refund, 800);
  assert.strictEqual(r.packages[2].refund, 800);
  assert.strictEqual(r.totalSelectedRefund, 2400, 'total refund must be $2400.00');
});

unit('acceptance case 2: only package 1 carries TPP', function () {
  /* 3 x $1000, TPP $200 on pkg 1 only, paid $3200 = $3000 + $200 TPP. */
  var r = partialTpp([1000, 1000, 1000], 200, [true, false, false], 3200);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.totalTpp, 200, 'totalTpp must count only TPP packages');
  assert.strictEqual(r.tripValue, 3200, 'trip value must fall with fewer TPPs');
  assert.strictEqual(r.packages[0].refund, 800, 'the TPP package refunds as today');
  assert.strictEqual(r.packages[1].refund, 0, 'no TPP means no refund');
  assert.strictEqual(r.packages[2].refund, 0, 'no TPP means no refund');
  assert.strictEqual(r.totalSelectedRefund, 800);
});

unit('acceptance case 3: live-tool figure is unchanged', function () {
  /* 3 x $1000, TPP $200 all three, paid $3000. This is the screenshot of the
     shipped tool, so it pins that an all-TPP booking still behaves exactly as
     it does today. */
  var r = partialTpp([1000, 1000, 1000], 200, [true, true, true], 3000);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.totalSelectedRefund, 1800, 'all-TPP must match today exactly');
  assert.strictEqual(r.packages[0].refund, 600);
});

unit('single-package toggles are implied true by the shared engine', function () {
  /* Cody's layout change hides both per-package checkboxes when there is one
     package. The DOM default for an absent checkbox is FALSE, so without this
     rule a one-package refund would silently come back $0.00. */
  var one = TCSCalc.impliedSinglePackageToggles('1');
  assert.ok(one, 'count 1 must imply the toggles');
  assert.strictEqual(one.selected, true, 'a lone package must be included');
  assert.strictEqual(one.hadTpp, true, 'a lone package must be treated as having TPP');

  assert.strictEqual(TCSCalc.impliedSinglePackageToggles('2'), null,
    'two packages must keep their own per-card toggles');
  assert.strictEqual(TCSCalc.impliedSinglePackageToggles('0'), null,
    'an invalid count must not imply anything');
  assert.strictEqual(TCSCalc.impliedSinglePackageToggles(''), null,
    'a blank count must not imply anything');
});

unit('implied toggles do NOT change the engine API for explicit callers', function () {
  /* B.T was explicit: computePartialRefund with one package and hadTpp false
     must still return $0.00. The implied rule is about what a UI COLLECTS when
     the controls are off screen, not about what the engine does with values it
     was actually given. */
  /* Paid 2000 and no TPP, so the tightened ceiling (package prices + TPP for
     packages that carried it) is exactly 2000. Paying 2481 here would be
     rejected for exceeding the trip value - correctly, since no TPP was
     bought - which would test the ceiling rather than the eligibility gate. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '1',
    tpp: '481',
    totalPackagePrice: '',
    amountPaid: '2000',
    packages: [{ price: '2000', selected: true, hadTpp: false }]
  });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.packages[0].refund, 0,
    'an explicit hadTpp false must still refund 0.00 with one package');
  assert.strictEqual(r.totalSelectedRefund, 0,
    'and must not contribute to the selected total');
});

unit('a single package with the implied toggles refunds the full 1600.00', function () {
  /* The end-to-end effect of the layout change: the UI collects no checkbox
     values, applies the shared implied rule, and the operator gets the same
     $1600.00 the equivalence anchor has always produced. */
  var implied = TCSCalc.impliedSinglePackageToggles('1');
  var r = TCSCalc.computePartialRefund({
    packageCount: '1',
    tpp: '481',
    totalPackagePrice: '',
    amountPaid: '2481',
    packages: [{ price: '2000', selected: implied.selected, hadTpp: implied.hadTpp }]
  });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.totalPackagePrice, 2000, 'derived from the single row');
  assert.strictEqual(r.totalSelectedRefund, 1600, 'the anchor value, via implied toggles');
});


unit('no TPP forces $0.00 even when include-in-refund is ticked', function () {
  /* The contradictory combination. Two independent toggles now exist and TPP
     eligibility must DOMINATE: an operator who ticks include-in-refund on a
     non-TPP package must still be paid nothing. */
  /* Paid 2200 = 2000 of packages + 200 TPP for the one package that had it,
     which is exactly the tightened trip value for this mix. */
  var r = partialTpp([1000, 1000], 200, [false, true], 2200, [true, true]);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.packages[0].hadTpp, false, 'hadTpp must be reported per package');
  assert.strictEqual(r.packages[0].selected, true, 'the toggles stay independent');
  assert.strictEqual(r.packages[0].refund, 0,
    'hadTpp false + selected true must still refund 0.00');
  /* ... and the non-TPP package must NOT contribute to the selected total. */
  assert.strictEqual(r.totalSelectedRefund, r.packages[1].refund,
    'a non-TPP package must add nothing to the total');
});

unit('a non-TPP package stays on the receipt at $0.00', function () {
  /* Cody was explicit: the checkboxes drive receipting, so non-TPP packages
     remain visible for tracking and the math record. Not hidden. */
  var r = partialTpp([1000, 1000, 1000], 200, [true, false, false], 3200);
  assert.strictEqual(r.packages.length, 3, 'all three packages must be reported');
  assert.strictEqual(r.packages[1].price, 1000, 'its price is still recorded');
  assert.strictEqual(r.packages[1].refund, 0);
});

unit('equivalence anchor: one-TPP form matches the single-package form', function () {
  /* The old workaround was to enter ONLY the TPP package. Proportional
     allocation returns the TPP package exactly its own price when the booking
     is fully paid, so the new form is additive for tracking with no money
     impact on the fully-paid case. If this breaks, the feature is mis-specified. */
  var single = TCSCalc.computeRefund(
    { totalCost: '2000', amountPaid: '2481', tpp: '481' },
    new Date(sandbox.frozenMs));
  assert.strictEqual(single.ok, true, single.error);
  assert.strictEqual(single.refund, 1600, 'baseline single-package refund');

  var three = partialTpp([2000, 2000, 2000], 481, [true, false, false], 6481);
  assert.strictEqual(three.ok, true, three.error);
  assert.strictEqual(three.totalSelectedRefund, 1600,
    'the 3-package one-TPP form must agree with the single-package form');
});

unit('partial payment derives the TPP package allocation', function () {
  /* Where the new form is genuinely better: $4000 against a $6481 trip. */
  var r = partialTpp([2000, 2000, 2000], 481, [true, false, false], 4000);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.packages[0].refund, 773,
    'TPP package refund must be derived, not guessed');
  assert.strictEqual(r.packages[1].refund, 0);
});

unit('the trip-value ceiling tightens when fewer packages carry TPP', function () {
  /* tripValue now depends on the TPP count, so the overpay guard moves. */
  var allTpp = partialTpp([1000, 1000, 1000], 200, [true, true, true], 3600);
  assert.strictEqual(allTpp.ok, true, 'paid 3600 is within an all-TPP trip value');

  var oneTpp = partialTpp([1000, 1000, 1000], 200, [true, false, false], 3600);
  assert.strictEqual(oneTpp.ok, false,
    'paid 3600 must now exceed the lower one-TPP trip value');
  assert.ok(/total trip value/i.test(oneTpp.error || ''), 'wrong error: ' + oneTpp.error);

  /* exactly at the tightened ceiling is still legal */
  var atCeiling = partialTpp([1000, 1000, 1000], 200, [true, false, false], 3200);
  assert.strictEqual(atCeiling.ok, true, atCeiling.error);
});

unit('the phantom-TPP guard survives the per-package sum', function () {
  /* af33718 exists because totalTpp was tppEach * packageCount, so a count
     above the rendered rows billed TPP for rows that never existed and
     silently under-refunded by $962. The multiplication has changed, so
     re-prove the guard still catches the original defect. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '5', tpp: '481',
    totalPackagePrice: '6000.00', amountPaid: '5000',
    packages: [{ price: '1000.00', selected: true, hadTpp: true },
               { price: '2000.00', selected: true, hadTpp: true },
               { price: '3000.00', selected: true, hadTpp: true }]
  });
  assert.strictEqual(r.ok, false, 'count 5 with 3 rows must still be rejected');
  assert.ok(/package price row/i.test(r.error || ''), 'wrong error: ' + r.error);
  assert.strictEqual(r.clampedPackageCount, null,
    'no clamp expected at count 5');
});

unit('the non-refundable rate is fixed at 20% and not an input', function () {
  /* Item 2: policy is always 20%, so the editable field is gone and the
     shared constant governs both paths. */
  assert.strictEqual(TCSCalc.REFUND_NONREFUNDABLE_RATE, 0.20);
  var r = partialTpp([1000], 200, [true], 1200);
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.packages[0].percentNonRefund, 200, '20% of $1000');
  /* A supplied nonRefundPercent must be IGNORED, not honoured. */
  var meddled = TCSCalc.computePartialRefund({
    packageCount: '1', tpp: '200', nonRefundPercent: '90',
    totalPackagePrice: '1000', amountPaid: '1200',
    packages: [{ price: '1000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(meddled.ok, true, meddled.error);
  assert.strictEqual(meddled.packages[0].percentNonRefund, 200,
    'the rate must be fixed, not read from input');
});

unit('hadTpp defaults ON so current behaviour is the default', function () {
  /* An entry with no hadTpp field must behave exactly as today. */
  var r = TCSCalc.computePartialRefund({
    packageCount: '2', tpp: '200',
    totalPackagePrice: '2000', amountPaid: '2400',
    packages: [{ price: '1000', selected: true },
               { price: '1000', selected: true }]
  });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.totalTpp, 400, 'absent hadTpp must count as TPP');
  assert.strictEqual(r.packages[0].hadTpp, true);
});

unit('amountPaid below totalTpp still behaves with mixed TPP', function () {
  var r = partialTpp([1000, 1000, 1000], 200, [true, true, false], 100);
  assert.strictEqual(r.ok, true, r.error);
  /* Nothing can be refunded: the pool is empty and the non-TPP row is gated. */
  r.packages.forEach(function (p, i) {
    assert.strictEqual(p.refund, 0, 'package ' + (i + 1) + ' must refund 0.00');
  });
  assert.strictEqual(r.totalTpp, 400, 'only the two TPP packages are charged');
});

unit('PARTIAL_DEFAULTS drops the percentage input', function () {
  assert.strictEqual(TCSCalc.PARTIAL_DEFAULTS.nonRefundPercent, undefined,
    'the editable percentage is gone');
});

unit('a single selected package still shows the big total', function () {
  /* Item 5: one package must be read the same way as several. */
  var one = partialTpp([1000, 1000], 200, [true, true], 2400, [true, false]);
  assert.strictEqual(one.ok, true, one.error);
  assert.strictEqual(one.selectedCount, 1);
  assert.strictEqual(one.showTotal, true, 'one package must show the big total');
  assert.strictEqual(one.totalSelectedRefund, one.packages[0].refund);

  var many = partialTpp([1000, 1000], 200, [true, true], 2400, [true, true]);
  assert.strictEqual(many.showTotal, true, 'several packages still show it');

  var none = partialTpp([1000, 1000], 200, [true, true], 2400, [false, false]);
  assert.strictEqual(none.selectedCount, 0);
  assert.strictEqual(none.showTotal, false, 'nothing selected shows no total');
});

unit('single-package mode derives Total Package Price in the ENGINE', function () {
  /* The field is redundant with one package, so a blank total must be derived
     from the single price row rather than demanded.

     This assertion exists because the first version of this feature lived in
     app.js only: the web app hid the field and quietly filled it in, while the
     HTA still required it. Two builds with different REQUIRED INPUTS. Parity
     could not see it, because parity compares calculation OUTPUT and both
     engines agreed perfectly once the input was supplied. The rule therefore
     belongs in calc.js, where both builds share it. */
  var derived = TCSCalc.computePartialRefund({
    packageCount: '1', tpp: '481', amountPaid: '2481',
    totalPackagePrice: '',
    packages: [{ price: '2000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(derived.ok, true, derived.error);
  assert.strictEqual(derived.totalPackagePrice, 2000, 'derived from the single row');
  assert.strictEqual(derived.totalSelectedRefund, 1600,
    'must equal the single-package refund');

  /* Omitting the key entirely behaves the same as a blank string. */
  var omitted = TCSCalc.computePartialRefund({
    packageCount: '1', tpp: '481', amountPaid: '2481',
    packages: [{ price: '2000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(omitted.ok, true, omitted.error);
  assert.strictEqual(omitted.totalSelectedRefund, 1600);

  /* A SUPPLIED total is still validated, never silently ignored. */
  var wrong = TCSCalc.computePartialRefund({
    packageCount: '1', tpp: '481', amountPaid: '2481',
    totalPackagePrice: '1999',
    packages: [{ price: '2000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(wrong.ok, false, 'a wrong typed total must still be caught');
  assert.ok(/add up to/i.test(wrong.error || ''), 'wrong error: ' + wrong.error);

  /* And a correct typed total still works. */
  var typed = TCSCalc.computePartialRefund({
    packageCount: '1', tpp: '481', amountPaid: '2481',
    totalPackagePrice: '2000',
    packages: [{ price: '2000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(typed.ok, true, typed.error);
  assert.strictEqual(typed.totalSelectedRefund, 1600);
});

unit('a blank total is still REQUIRED with more than one package', function () {
  /* Deriving is only safe when there is exactly one row. With two or more the
     blank total must still produce the complete-the-fields error, because the
     reconciliation check is the only thing catching a mistyped package price. */
  var blank = TCSCalc.computePartialRefund({
    packageCount: '2', tpp: '200', amountPaid: '2400',
    totalPackagePrice: '',
    packages: [{ price: '1000', selected: true, hadTpp: true },
               { price: '1000', selected: true, hadTpp: true }]
  });
  assert.strictEqual(blank.ok, false, 'two packages must still require the total');
  assert.ok(/please complete/i.test(blank.error || ''), 'wrong error: ' + blank.error);
});

unit('bounds constants match the documented thresholds', function () {
  assert.strictEqual(TCSCalc.MAX_PAYMENTS, 120);
  assert.strictEqual(TCSCalc.MAX_PACKAGES, 50);
  assert.strictEqual(TCSCalc.PARTIAL_MAX_PACKAGES, TCSCalc.MAX_PACKAGES);
});

unit('HTA and port declare the same thresholds', function () {
  var fs = require('fs');
  var src = fs.readFileSync(HTA_PATH, 'utf8');
  assert.ok(/var MAX_PAYMENTS = 120;/.test(src), 'HTA MAX_PAYMENTS is not 120');
  assert.ok(/var MAX_PACKAGES = 50;/.test(src), 'HTA MAX_PACKAGES is not 50');
  assert.ok(/function isFiniteNumber/.test(src), 'HTA lacks isFiniteNumber');
});

/* =====================================================================
 * Report
 * =================================================================== */

console.log('');
console.log('Travel Calculator Suite - web port parity suite');
console.log('HTA under test: ' + HTA_PATH);
console.log('');

/* Failure detail is bounded. A single mismatch can carry multi-kilobyte HTML,
   and a broad fault produces dozens of them; left unbounded the report ran to
   ~400KB, which (combined with process.exit below) could truncate the summary
   lines when stdout is a pipe. Keep the detail useful but finite. */
var MAX_FAILURES_SHOWN = 25;
var MAX_VALUE_CHARS = 300;

function clip(s) {
  s = String(s);
  return s.length > MAX_VALUE_CHARS
    ? s.slice(0, MAX_VALUE_CHARS) + '... [' + s.length + ' chars total]'
    : s;
}

if (failures.length) {
  failures.slice(0, MAX_FAILURES_SHOWN).forEach(function (f) {
    console.log('FAIL [' + f.kind + '] ' + f.name);
    f.mismatches.forEach(function (m) {
      console.log('   field: ' + m.field);
      console.log('     HTA : ' + clip(m.hta));
      console.log('     PORT: ' + clip(m.port));
    });
    console.log('');
  });
  if (failures.length > MAX_FAILURES_SHOWN) {
    console.log('... and ' + (failures.length - MAX_FAILURES_SHOWN) +
                ' more failing scenarios (detail suppressed)');
    console.log('');
  }
}

/* Honest accounting: most scenarios run the HTA's own functions live, but the
   93 refund-tab scenarios now compare against a golden fixture captured from
   the HTA at 513f990, because spec item 1 merged that tab away. Reporting them
   all as "live" would overstate what this suite checks. */
var goldenCount = Object.keys(GOLDEN).length;
var scenarioCount = passed + failed - unitPassed;
console.log('scenarios compared against live HTA code: ' + (scenarioCount - goldenCount));
console.log('scenarios compared against the captured 513f990 refund golden: ' + goldenCount);
console.log('unit invariants: ' + unitPassed);
console.log('PASSED: ' + passed);
console.log('FAILED: ' + failed);
console.log('');

/* Set exitCode rather than calling process.exit(), so queued stdout writes
   flush before the process ends. process.exit() discards pending async writes
   when stdout is a pipe, which silently truncated this report under a parent
   process that captures output. */
if (failed > 0) {
  console.log('RESULT: PARITY BROKEN');
  process.exitCode = 1;
} else {
  console.log('RESULT: byte-identical parity with the HTA, live where the HTA still has the code and against the captured golden where item 1 removed it');
  process.exitCode = 0;
}
