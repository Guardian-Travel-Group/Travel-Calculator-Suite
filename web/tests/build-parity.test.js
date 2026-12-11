/*!
 * build-parity.test.js - asserts the HTA and the web build present the SAME
 * USER-VISIBLE STRINGS.
 *
 * WHY THIS EXISTS
 *
 * parity.test.js compares calculation OUTPUT for given raw inputs. Both builds
 * share calc.js semantics, so they agree on arithmetic perfectly - and reported
 * 715 passed / 0 failed while the HTA still shipped three tabs, different field
 * labels, and a different non-TPP receipt line. Every one of those divergences
 * lives in the UI layer: which tabs exist, which fields are visible, what the
 * labels say. Output parity cannot see any of it.
 *
 * So this suite reads both builds as TEXT and diffs the strings an operator
 * actually reads. It is deliberately dumb: no DOM, no execution, just
 * extraction and comparison, because the thing being protected is that two
 * separately-maintained files keep saying the same words.
 *
 * Cody is teaching new staff from both builds. Two products that look
 * different are worse than either alone.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var assert = require('assert');

var ROOT = path.resolve(__dirname, '..', '..');
var HTA = fs.readFileSync(path.join(ROOT, 'TCS V5'), 'utf8');
var WEBAPP = fs.readFileSync(path.join(ROOT, 'web', 'Webapp.html'), 'utf8');
var APPJS = fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'app.js'), 'utf8');
var CALCJS = fs.readFileSync(path.join(ROOT, 'web', 'assets', 'js', 'calc.js'), 'utf8');

/* Renderers for the DYNAMIC comparisons. Static extraction cannot see text
   that is assembled at runtime, so those checks render both builds instead. */
var RENDER = require('./render-cards');
var SANDBOX = require('./hta-sandbox').createSandbox(path.join(ROOT, 'TCS V5'));

/* Compare the WORDS an operator reads, not the element boundaries carrying
   them: the web build wraps each label and value in its own <span> while the
   HTA emits "label value" in one <div>. Both read the same on screen, so only
   whitespace is normalised - every wording, ordering and punctuation
   difference stays visible. */
function norm(list) {
  return list.join(' ').replace(/\s+/g, ' ').trim();
}

/* Input shapes for the rendered-output comparison. Chosen to cover the TPP
   eligibility branches, a partial payment, an unselected package and the
   single-package layout, so the non-TPP sentence and the Math line are both
   exercised. */
var SHAPES = [
  { name: '3 packages, TPP on all, paid 3600', raw: {
      packageCount: '3', tpp: '200', totalPackagePrice: '3000', amountPaid: '3600',
      packages: [{ price: '1000', selected: true, hadTpp: true },
                 { price: '1000', selected: true, hadTpp: true },
                 { price: '1000', selected: true, hadTpp: true }] } },
  { name: '3 packages, TPP on package 1 only, paid 3200', raw: {
      packageCount: '3', tpp: '200', totalPackagePrice: '3000', amountPaid: '3200',
      packages: [{ price: '1000', selected: true, hadTpp: true },
                 { price: '1000', selected: true, hadTpp: false },
                 { price: '1000', selected: true, hadTpp: false }] } },
  { name: 'partial payment with one package unselected', raw: {
      packageCount: '2', tpp: '481', totalPackagePrice: '4000', amountPaid: '2000',
      packages: [{ price: '2000', selected: true, hadTpp: true },
                 { price: '2000', selected: false, hadTpp: true }] } },
  { name: 'single-package layout', raw: {
      packageCount: '1', tpp: '481', totalPackagePrice: '', amountPaid: '2481',
      singlePackageLayout: true, singlePackagePrice: '2000' } }
];

var failures = [];
var checks = 0;

function check(name, fn) {
  checks++;
  try {
    fn();
    console.log('  ok   ' + name);
  } catch (e) {
    failures.push({ name: name, message: e.message });
    console.log('  FAIL ' + name);
    console.log('       ' + String(e.message).split('\n').join('\n       '));
  }
}

/* ---------- extraction helpers ----------
   Entities are decoded so '&#8212;' in one build and a literal character in
   the other are not reported as a difference in WORDING. */
function decode(s) {
  return String(s)
    .replace(/&#8212;/g, '\u2014')
    .replace(/&#8220;/g, '\u201c')
    .replace(/&#8221;/g, '\u201d')
    .replace(/&#8217;/g, '\u2019')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* Tab button labels, in document order. */
function htaTabs() {
  var out = [];
  var re = /<button[^>]*class="tabBtn[^"]*"[^>]*>([^<]*)<\/button>/g;
  var m;
  while ((m = re.exec(HTA))) out.push(decode(m[1]));
  return out;
}
function webTabs() {
  var out = [];
  var re = /<button[^>]*class="tab"[^>]*>([^<]*)<\/button>/g;
  var m;
  while ((m = re.exec(WEBAPP))) out.push(decode(m[1]));
  return out;
}

/* Field labels keyed by the input id they are `for`, so a label can be
   compared against its counterpart rather than by position. */
function labelsByFor(src) {
  var out = {};
  var re = /<label[^>]*for="([^"]+)"[^>]*>([\s\S]*?)<\/label>/g;
  var m;
  while ((m = re.exec(src))) {
    var id = m[1];
    /* Strip any nested markup (the web build puts hints in a child span). */
    var text = decode(m[2].replace(/<[^>]*>/g, ' '));
    if (id.indexOf("' +") !== -1) continue;   /* generated rows, handled below */
    out[id] = text;
  }
  return out;
}

/* Hint text, keyed by the field id it belongs to. The HTA and the web build
   are allowed to MARK UP hints differently; the words must match. */
function hints(src) {
  var out = {};
  /* web: <label for=x>Label</label> ... <span class="field__hint">Text</span>
     hta: <div class="fieldHint">Text</div> inside the same .field block */
  var blocks = src.split(/<div class="field"/);
  blocks.forEach(function (b) {
    var idM = /id="([^"]+)"/.exec(b);
    var hintM = /class="(?:field__hint|fieldHint)"[^>]*>([\s\S]*?)</.exec(b);
    if (idM && hintM) out[idM[1]] = decode(hintM[1]);
  });
  return out;
}

/* Every quoted sentence an operator can see as an ERROR. Both builds must be
   able to produce exactly the same set.

   Matching is anchored on the opening quote so a sentence is only taken when
   it starts a string literal; an earlier, looser version matched mid-string
   and dragged in labels, hint text and even a fragment of JS
   ("Error(byId('errorBox3'), 'Number of packages...").

   Markup-wrapped messages are handled by stripping a leading HTML tag, which
   is how the HTA emits its inline notices
   ('<div class="lineItem">Check the package...</div>'). */
function errorStrings(src) {
  var out = [];
  var seen = {};
  function take(raw) {
    var s = decode(String(raw).replace(/^<[^>]+>/, ''));
    if (!/^[A-Z][a-z]/.test(s)) return;
    if (NON_ERROR.indexOf(s) !== -1) return;
    if (seen[s]) return;
    seen[s] = true;
    out.push(s);
  }

  /* (a) plain string literals: "Negative values are not allowed." */
  var re = /(["'])((?:<[^>]+>)?[A-Z][^"']{18,200}?[.?])\1/g;
  var m;
  while ((m = re.exec(src))) take(m[2]);

  /* (b) messages wrapped in markup that itself contains quotes, which breaks
         the quote-anchored match above. The HTA emits its inline notices this
         way: '<div class="lineItem">Check the package ...</div>'. */
  var re2 = /<(?:div|span|strong)[^>]*>([A-Z][^<"']{18,200}?[.?])</g;
  while ((m = re2.exec(src))) take(m[1]);

  return out.sort();
}

/* Operator-visible text that is NOT an error message. Compared separately by
   the label and hint checks above, so including it here would double-count and
   make this check noisy. */
var NON_ERROR = [
  'Does Payment 1 Match the Deposit?',
  'Does not include TPP.',
  'Percent of the package price.',
  'Rounded to the nearest dollar.',
  'Total received, including TPP.',
  'Maximum 50.',
  'Use either a percentage-based deposit or a fixed dollar deposit.',
  "The non-refundable percentage is calculated separately from each package's own price. TPP is non-refundable per package."
];

/* Strings that belong to code with no counterpart in the other build, and so
   cannot be compared. Each one needs a reason. */
var UNPAIRED = {
  /* computeRefund is still live engine code and still unit-tested, but the
     HTA's Refund TAB was merged away by spec item 1, so the HTA no longer has
     a UI that can surface this message. */
  'Please enter valid non-negative numbers.': 'computeRefund has no HTA tab after the item-1 merge'
};

function diffSets(aName, a, bName, b) {
  var onlyA = a.filter(function (x) { return b.indexOf(x) === -1; });
  var onlyB = b.filter(function (x) { return a.indexOf(x) === -1; });
  var msg = '';
  if (onlyA.length) msg += '\nonly in ' + aName + ':\n  - ' + onlyA.join('\n  - ');
  if (onlyB.length) msg += '\nonly in ' + bName + ':\n  - ' + onlyB.join('\n  - ');
  return msg;
}

console.log('');
console.log('Travel Calculator Suite - BUILD parity (user-visible strings)');
console.log('HTA : ' + path.join(ROOT, 'TCS V5'));
console.log('web : ' + path.join(ROOT, 'web', 'Webapp.html'));
console.log('');

/* ---------- 1. tabs ---------- */
check('both builds expose the same tabs, in the same order', function () {
  var h = htaTabs();
  var w = webTabs();
  assert.deepStrictEqual(h, w,
    'tab labels differ\n  HTA: ' + JSON.stringify(h) + '\n  web: ' + JSON.stringify(w));
});

check('neither build still exposes a separate Refund Calculator tab', function () {
  var all = htaTabs().concat(webTabs());
  var stale = all.filter(function (t) {
    return t === 'Refund Calculator' || t === 'Partial Package Refunds';
  });
  assert.deepStrictEqual(stale, [],
    'spec item 1 merges these away; still present: ' + JSON.stringify(stale));
});

/* ---------- 2. field labels ---------- */
check('shared field labels are identical', function () {
  var h = labelsByFor(HTA);
  var w = labelsByFor(WEBAPP);
  var shared = Object.keys(w).filter(function (k) { return h[k] !== undefined; });
  assert.ok(shared.length >= 8, 'expected to compare the real form, got ' + shared.length);
  var bad = [];
  shared.forEach(function (k) {
    if (h[k] !== w[k]) bad.push(k + '\n      HTA: "' + h[k] + '"\n      web: "' + w[k] + '"');
  });
  assert.strictEqual(bad.length, 0, 'label text differs for:\n    ' + bad.join('\n    '));
});

check('no orphaned refund-tab fields remain in either build', function () {
  var orphans = ['refundTotalCost', 'refundAmountPaid', 'refundTpp'];
  var present = orphans.filter(function (id) {
    return new RegExp('id="' + id + '"').test(HTA) || new RegExp('id="' + id + '"').test(WEBAPP);
  });
  assert.deepStrictEqual(present, [],
    'these belong to the merged-away tab: ' + JSON.stringify(present));
});

check('the old refund tab\'s labels are gone from both builds', function () {
  var stale = ['Total Package Cost', 'Amount Participant Paid'];
  var found = [];
  stale.forEach(function (s) {
    if (HTA.indexOf('>' + s + '<') !== -1) found.push('HTA: ' + s);
    if (WEBAPP.indexOf('>' + s + '<') !== -1) found.push('web: ' + s);
  });
  assert.deepStrictEqual(found, [], 'stale labels: ' + JSON.stringify(found));
});

/* ---------- 3. hints ---------- */
check('field hints are identical and in the same place', function () {
  var h = hints(HTA);
  var w = hints(WEBAPP);
  var keys = Object.keys(w).concat(Object.keys(h)).filter(function (v, i, a) {
    return a.indexOf(v) === i;
  });
  assert.ok(keys.length >= 2, 'expected the TPP hints, found ' + JSON.stringify(keys));
  var bad = [];
  keys.forEach(function (k) {
    if (h[k] !== w[k]) {
      bad.push(k + '\n      HTA: ' + JSON.stringify(h[k]) + '\n      web: ' + JSON.stringify(w[k]));
    }
  });
  assert.strictEqual(bad.length, 0, 'hint text differs for:\n    ' + bad.join('\n    '));
});

check('both hints say TPP is excluded from price and included in paid', function () {
  var w = hints(WEBAPP);
  var joined = Object.keys(w).map(function (k) { return w[k]; }).join(' | ');
  assert.ok(/does not include tpp/i.test(joined), 'missing the price hint: ' + joined);
  assert.ok(/including tpp/i.test(joined), 'missing the paid hint: ' + joined);
});

/* ---------- 4. error messages ---------- */
check('operator-facing error sentences match between builds', function () {
  var h = errorStrings(HTA);
  /* The web build splits these across the engine (calc.js) and the UI layer
     (app.js) - e.g. "Number of packages must be at least 1." is raised while
     rendering rows, not while calculating. Comparing against calc.js alone
     under-reports, so both sources are considered together. */
  var w = errorStrings(CALCJS + '\n' + APPJS).filter(function (s) {
    return !UNPAIRED[s];
  });
  assert.ok(h.length >= 6, 'extracted too few HTA errors: ' + h.length);
  var d = diffSets('HTA', h, 'web (calc.js + app.js)', w);
  assert.strictEqual(d, '', 'error wording differs:' + d);
});

/* ---------- 5. receipt wording ---------- */
check('the non-TPP receipt line is worded identically in both builds', function () {
  var re = /No TPP purchased - this package is not refundable/;
  assert.ok(re.test(HTA), 'HTA is missing the agreed non-TPP line');
  assert.ok(re.test(APPJS), 'app.js is missing the agreed non-TPP line');
  /* and the superseded wording is gone */
  assert.ok(!/Not purchased - package not refundable/.test(APPJS),
    'app.js still carries the old divergent wording');
});

check('button text matches between builds', function () {
  function btns(src, re) {
    var out = [];
    var m;
    while ((m = re.exec(src))) out.push(decode(m[1]));
    return out.sort().filter(function (v, i, a) { return a.indexOf(v) === i; });
  }
  var h = btns(HTA, /<button[^>]*onclick="(?:calculate|reset)[^"]*"[^>]*>([^<]*)<\/button>/g);
  var w = btns(WEBAPP, /<button[^>]*class="btn[^"]*"[^>]*>([^<]*)<\/button>/g);
  var d = diffSets('HTA', h, 'web', w);
  assert.strictEqual(d, '', 'button text differs:' + d);
});

/* ---------- 6. single-package mode exists in BOTH UIs ---------- */
check('both builds hide Total Package Price when there is one package', function () {
  assert.ok(/partialTotalPackagePriceField/.test(HTA),
    'the HTA has no wrapper id to hide');
  assert.ok(/partialTotalPackagePriceField/.test(WEBAPP),
    'the web build has no wrapper id to hide');
  assert.ok(/function syncSinglePackageMode/.test(HTA),
    'the HTA never hides the field');
  assert.ok(/syncSinglePackageMode/.test(APPJS),
    'the web build never hides the field');
});

check('panel headings match between builds', function () {
  /* The HTA uses <h2> for panel headings and the web build uses <h3>; the
     LEVEL is a styling choice, the WORDS are what an operator reads. This
     check was added after a screenshot showed the HTA saying "Partial Refund
     Results" while the web build said "Refund Results" - the label, hint and
     tab checks all passed, because none of them looked at headings. */
  function heads(src, re) {
    var out = [];
    var m;
    while ((m = re.exec(src))) out.push(decode(m[1]));
    return out.sort().filter(function (v, i, a) { return a.indexOf(v) === i; });
  }
  var h = heads(HTA, /<h2>([^<]*)<\/h2>/g);
  var w = heads(WEBAPP, /<h3>([^<]*)<\/h3>/g);
  /* Headings that exist only in the web build's richer form layout are not a
     divergence in WORDING; the HTA has no equivalent sub-panel. */
  var WEB_ONLY = ['Booking details', 'Receipt details', 'Package prices'];
  w = w.filter(function (x) { return WEB_ONLY.indexOf(x) === -1; });
  /* The HTA keeps a long-form Instructions panel; the web build renders the
     same content inside the tab body rather than as a titled panel. */
  h = h.filter(function (x) { return x !== 'Instructions'; });
  var d = diffSets('HTA', h, 'web', w);
  assert.strictEqual(d, '', 'panel heading wording differs:' + d);
});

/* ---------- 8. dynamically built text, compared as RENDERED ---------- */
check('package-card rendered text is identical in both builds', function () {
  /* The per-package card is built in JAVASCRIPT in both builds, so its text
     never appears in the static markup the checks above read. That blind spot
     hid a real divergence: the HTA said "Include this package in refund" and
     "This package had TPP" while the web build said "Include in refund" and
     "Had TPP" - different words on the same two controls, under a green gate.

     Extracting more literals would only move the boundary: the next
     runtime-built string nobody enumerated would be invisible again. So both
     builds are RENDERED and the visible text is read back. The web build runs
     its real app.js against mini-dom.js; the HTA runs its real
     updatePartialPackageInputs in the sandbox. Nothing here lists expected
     wording, so a label no one thought of is still compared. */
  [2, 3].forEach(function (count) {
    var web = RENDER.renderWebCards(count, {});
    var hta = RENDER.renderHtaCards(count, {});
    var w = norm(web.cards);
    var h = norm(RENDER.textFromHtml(hta.html));
    assert.ok(h.length > 20, 'HTA rendered no card text at count ' + count);
    assert.ok(w.length > 20, 'web rendered no card text at count ' + count);
    assert.strictEqual(h, w,
      'package-card rendered text differs at count ' + count +
      '\n      HTA: ' + h + '\n      web: ' + w);
  });
});

check('refund summary and results read identically in both builds', function () {
  /* The same mechanism applied to every other runtime-built string: summary
     group headings, row labels, the per-package result lines, the Math line
     and the non-TPP sentence. This caught the HTA emitting a flat,
     colon-suffixed summary while the web build rendered calc.js's row groups
     as headings - the same figures read in two different shapes. */
  SHAPES.forEach(function (s) {
    var hta = SANDBOX.runPartialRefund(s.raw);
    var web = RENDER.renderWebRefund(s.raw);
    ['error', 'summary', 'results'].forEach(function (part) {
      var h = norm(RENDER.textFromHtml(hta[part]));
      var w = norm(web[part] || []);
      assert.strictEqual(h, w,
        'rendered ' + part + ' differs for ' + s.name +
        '\n      HTA: ' + h.slice(0, 400) + '\n      web: ' + w.slice(0, 400));
    });
  });
});

check('single package renders no card and no checkboxes in either build', function () {
  /* Cody's layout change, verified through the renderer rather than by
     reading the source: at count 1 the card must not exist at all, which
     also means neither checkbox exists. */
  var web = RENDER.renderWebCards(1, {});
  var hta = RENDER.renderHtaCards(1, {});
  assert.strictEqual(norm(web.cards), '', 'web rendered a card at count 1');
  assert.strictEqual(norm(RENDER.textFromHtml(hta.html)), '',
    'HTA rendered a card at count 1');
  assert.ok(web.singleFieldHidden === false && hta.singleFieldHidden === false,
    'the single-package Package Price field must be VISIBLE at count 1');
  assert.ok(web.totalFieldHidden === true && hta.totalFieldHidden === true,
    'Total Package Price must be hidden at count 1 in both builds');
});

/* ---------- 11. PAYMENT tab, rendered (read-only observation) ---------- */

/* KNOWN, PENDING-CODY DIVERGENCES ON THE PAYMENT TAB.
   Both are cosmetic differences that already existed before this check was
   written, and fixing either one is an edit INSIDE the Payment Calculator -
   Cody's explicit boundary - so they are awaiting his decision.

   This is an EXPLICIT ENUMERATION, not a pattern. Each entry names the exact
   HTA text and the exact web text it is allowed to differ by, and the
   substitution is applied as a whole-string replacement. Nothing else can
   slip through: a third divergence, a reworded label, a missing line or a
   changed amount all still fail. When Cody rules, delete the entry and the
   check tightens with no other edit.

     1. label separator - HTA "Deposit:" vs web "Deposit" (every payment row)
     2. adjustment note - HTA "(final adjusted)" vs web "final adjusted",
        which the web build renders as a styled badge rather than parentheses

   Entry 2 was found BY this check on its first run, which is the point of
   rendering rather than reading source. It is reported to B.T for Cody's
   decision rather than quietly normalised away. */
var PAYMENT_KNOWN_DIVERGENCES = [
  { name: 'adjustment note parentheses', hta: '(final adjusted)', web: 'final adjusted' }
];

/* The label separator is positional rather than a fixed string, so it is
   handled separately - still narrowly: a colon is only dropped where it sits
   immediately before whitespace or the end, i.e. between a label and its
   amount. It cannot absorb a wording change. */
var ALLOW_PAYMENT_LABEL_COLON = true;

function paymentNorm(list) {
  var s = norm(list);
  PAYMENT_KNOWN_DIVERGENCES.forEach(function (d) {
    s = s.split(d.hta).join(d.web);
  });
  if (ALLOW_PAYMENT_LABEL_COLON) {
    s = s.replace(/:(?=\s|$)/g, '');
  }
  /* Re-collapse after substitution. Removing text can leave a double space
     behind, and a comparison that then differs only by whitespace would be a
     FALSE DIFFERENCE - it would report drift that an operator cannot see, and
     (worse) it would let a too-broad allowlist look narrow: the widening
     mutant below was initially UNDETECTED only because the whitespace it left
     behind made two otherwise-identical strings compare unequal. */
  return s.replace(/\s+/g, ' ').trim();
}

var PAYMENT_SHAPES = [
  { name: 'default 2500 at 20% over 6, first matches deposit',
    raw: { packagePrice: '2500', depositType: 'percent', depositPercent: '20',
           totalPayments: '6', firstMatchesDeposit: 'yes' } },
  { name: 'comma-formatted price 4,250 at 20% over 4',
    raw: { packagePrice: '4,250', depositType: 'percent', depositPercent: '20',
           totalPayments: '4', firstMatchesDeposit: 'yes' } },
  { name: 'first payment does not match the deposit',
    raw: { packagePrice: '2500', depositType: 'percent', depositPercent: '20',
           totalPayments: '6', firstMatchesDeposit: 'no' } },
  { name: 'fixed deposit amount rather than a percentage',
    raw: { packagePrice: '3000', depositType: 'amount', depositAmount: '500',
           totalPayments: '5', firstMatchesDeposit: 'no' } },
  { name: 'uneven division that needs cent distribution',
    raw: { packagePrice: '1000', depositType: 'percent', depositPercent: '10',
           totalPayments: '3', firstMatchesDeposit: 'no' } },
  { name: 'deposit above the package price is an error',
    raw: { packagePrice: '1000', depositType: 'amount', depositAmount: '5000',
           totalPayments: '3', firstMatchesDeposit: 'no' } }
];

check('payment output reads identically in both builds', function () {
  /* THE DEFECT THIS CLOSES: parity.test.js compares payments through
     legacy-render.js, a harness REIMPLEMENTATION, so the shipping app.js
     payment rendering was never rendered or compared by any gate. Corrupting
     a payment label in app.js left parity 727/0 and build-parity 17/0 fully
     green - reproduced before this check was written.

     This renders the REAL app.js against the REAL HTA. It is read-only
     observation: no payment behaviour, markup, wording or arithmetic is
     changed by adding it. */
  PAYMENT_SHAPES.forEach(function (s) {
    var hta = SANDBOX.runPayments(s.raw);
    var web = RENDER.renderWebPayments(s.raw);
    ['error', 'summary', 'results'].forEach(function (part) {
      var h = paymentNorm(RENDER.textFromHtml(hta[part]));
      var w = paymentNorm(web[part] || []);
      assert.strictEqual(h, w,
        'rendered payment ' + part + ' differs for ' + s.name +
        '\n      HTA: ' + h.slice(0, 400) + '\n      web: ' + w.slice(0, 400));
    });
  });
});

check('the payment allowlist is narrow enough to still catch real drift', function () {
  /* An allowlist that could swallow future divergence would be worse than no
     check. This proves the exception only forgives the colon: the same
     comparison, run against deliberately reworded and truncated payment text,
     must still fail. */
  var reworded = paymentNorm(['Deposit:', '$500.00', 'Instalment 1:', '$400.00']);
  var original = paymentNorm(['Deposit:', '$500.00', 'Payment 1:', '$400.00']);
  assert.notStrictEqual(reworded, original,
    'the allowlist hides a WORDING change - it is too broad');

  var missingLine = paymentNorm(['Deposit:', '$500.00']);
  assert.notStrictEqual(missingLine, original,
    'the allowlist hides a MISSING line - it is too broad');

  var changedAmount = paymentNorm(['Deposit:', '$500.00', 'Payment 1:', '$401.00']);
  assert.notStrictEqual(changedAmount, original,
    'the allowlist hides a CHANGED amount - it is too broad');

  /* A THIRD divergence of the same cosmetic family must still fail: only the
     two enumerated entries are forgiven, not "cosmetic differences" in
     general. */
  var thirdDivergence = paymentNorm(['Deposit:', '$500.00', 'Payment 1:', '$400.00 (rounded)']);
  assert.notStrictEqual(thirdDivergence, original,
    'the allowlist forgives an UNENUMERATED difference - it is a pattern, not a list');

  /* And the two known entries ARE forgiven. */
  assert.strictEqual(paymentNorm(['Deposit:', '$500.00']),
    paymentNorm(['Deposit', '$500.00']),
    'the colon exception is not actually applying');
  assert.strictEqual(paymentNorm(['Payment 6: $333.35 (final adjusted)']),
    paymentNorm(['Payment 6 $333.35 final adjusted']),
    'the adjustment-note exception is not actually applying');
});


/* ---------- 9. field PLACEMENT, not just field text ---------- */
check('single package puts Package Price in Receipt details in both builds', function () {
  /* Cody's layout rule: with ONE package the price is a normal field in the
     Receipt details panel, and the per-package card (with both checkboxes)
     disappears. Placement drift - the field living in a card in one build and
     in the panel in the other - is exactly what this gate exists to stop, and
     labels/hints/headings cannot see it. */
  [['HTA', HTA], ['web', WEBAPP]].forEach(function (pair) {
    var name = pair[0], src = pair[1];
    assert.ok(/id="partialSinglePackagePriceField"/.test(src),
      name + ' has no single-package Package Price slot in Receipt details');
    /* Compare MARKUP positions, not the first textual mention: both builds
       reference these ids in their script blocks long before the markup, so a
       plain indexOf finds the JavaScript and reports a false divergence.
       Anchor on the id="..." attribute form, which only appears in markup. */
    var countAt = src.indexOf('id="partialPackageCount"');
    var slotAt = src.indexOf('id="partialSinglePackagePriceField"');
    var cardsAt = src.indexOf('id="partialPackageInputs"');
    assert.ok(countAt !== -1 && slotAt !== -1 && cardsAt !== -1,
      name + ' is missing one of the markup anchors');
    assert.ok(slotAt > countAt && slotAt < cardsAt,
      name + ' places the single-package price outside Receipt details');
  });
});

check('both builds imply the per-package toggles when there is one package', function () {
  /* With the card hidden there are no checkboxes to read, and the DOM default
     for an absent include-in-refund control is FALSE - which would make a
     one-package refund silently return $0.00. Both builds must therefore
     imply both toggles true, and both must do it by calling the SAME shared
     helper rather than each inventing the rule. */
  assert.ok(/TCSCalc\.impliedSinglePackageToggles|impliedSinglePackageToggles/.test(HTA),
    'the HTA does not use the shared implied-toggle helper');
  assert.ok(/impliedSinglePackageToggles/.test(APPJS),
    'the web build does not use the shared implied-toggle helper');
  assert.ok(/function impliedSinglePackageToggles/.test(CALCJS),
    'calc.js does not define the shared implied-toggle helper');
});

console.log('');
console.log('checks: ' + checks);
console.log('PASSED: ' + (checks - failures.length));
console.log('FAILED: ' + failures.length);
if (failures.length) {
  console.log('');
  console.log('RESULT: BUILDS DIVERGE - an operator sees two different products');
  process.exit(1);
}
console.log('');
console.log('RESULT: both builds present identical user-visible strings');
