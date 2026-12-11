/*!
 * render-cards.js - render the per-package card from BOTH builds and return
 * the text an operator actually reads.
 *
 * The web side runs the REAL app.js (updatePartialPackageInputs) against
 * mini-dom.js. The HTA side runs the REAL updatePartialPackageInputs from
 * TCS V5 and captures the HTML it assigns to partialPackageInputs.innerHTML.
 *
 * Nothing here enumerates expected strings: both sides are rendered and the
 * visible text is read back out, so a label that nobody thought to list is
 * still compared.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var miniDom = require('./mini-dom');

var REPO = path.resolve(__dirname, '..', '..');

/* ---------------------------------------------------------------- web ---- */

/* The ids app.js expects to find in the markup. Built from Webapp.html so the
   list cannot drift away from the real page. */
function idsFromMarkup(html) {
  var ids = [];
  var re = /id="([A-Za-z0-9_-]+)"/g;
  var m;
  while ((m = re.exec(html))) ids.push(m[1]);
  return ids.filter(function (v, i, a) { return a.indexOf(v) === i; });
}

function renderWebCards(count, values) {
  var ctx = bootWeb();
  var document = ctx.document;
  document.getElementById('partialPackageCount').value = String(count);
  Object.keys(values || {}).forEach(function (id) {
    var el = document.getElementById(id);
    if (el) el.value = values[id];
  });
  ctx.app.updatePartialPackageInputs();

  /* The single-package slot may not exist in an older build. Report its
     absence as a value rather than throwing, so a label comparison still
     reports the LABELS instead of dying on a missing element. */
  var singleField = document.getElementById('partialSinglePackagePriceField');
  var totalField = document.getElementById('partialTotalPackagePriceField');
  return {
    cards: miniDom.visibleText(document.getElementById('partialPackageInputs')),
    singleFieldHidden: singleField ? singleField.style.display === 'none' : null,
    totalFieldHidden: totalField ? totalField.style.display === 'none' : null
  };
}

/* Render the REAL web build's refund output. This runs app.js's own
   calculatePartialRefund and reads back the text it put on screen - NOT
   legacy-render.js, which is a test-only re-rendering of the HTA's markup and
   would compare the HTA against a harness instead of against the shipping UI. */
function renderWebRefund(raw) {
  var ctx = bootWeb();
  var document = ctx.document;

  document.getElementById('partialPackageCount').value = String(raw.packageCount);
  ctx.app.updatePartialPackageInputs();

  document.getElementById('partialTpp').value = raw.tpp === undefined ? '' : raw.tpp;
  document.getElementById('partialAmountPaid').value = raw.amountPaid === undefined ? '' : raw.amountPaid;
  document.getElementById('partialTotalPackagePrice').value =
    raw.totalPackagePrice === undefined ? '' : raw.totalPackagePrice;

  if (raw.singlePackageLayout) {
    document.getElementById('partialSinglePackagePrice').value = raw.singlePackagePrice;
  } else {
    (raw.packages || []).forEach(function (pkg, idx) {
      if (!pkg) return;
      var i = idx + 1;
      var price = document.getElementById('partialPackagePrice' + i);
      var sel = document.getElementById('partialPackageCancel' + i);
      var tpp = document.getElementById('partialPackageHadTpp' + i);
      if (price) price.value = pkg.price;
      if (sel) sel.checked = !!pkg.selected;
      if (tpp) tpp.checked = pkg.hadTpp === undefined ? true : !!pkg.hadTpp;
    });
  }

  ctx.app.calculatePartialRefund();

  return {
    error: miniDom.visibleText(document.getElementById('errorBox3')),
    summary: miniDom.visibleText(document.getElementById('summaryBox3')),
    results: miniDom.visibleText(document.getElementById('resultsBox3'))
  };
}

/* Render the REAL web build's PAYMENT output. The payment path had the same
   blind spot the refund path used to have: parity.test.js routes payments
   through legacy-render.js, a harness reimplementation, so the shipping
   app.js payment rendering was never compared to anything. A corrupted
   payment label passed both gates. This renders the real thing.

   READ-ONLY with respect to the Payment Calculator: it calls the existing
   calculatePayments and reads the text back. No payment code, markup,
   wording or arithmetic is touched. */
function renderWebPayments(raw) {
  var ctx = bootWeb();
  var document = ctx.document;

  function set(id, value) {
    var el = document.getElementById(id);
    if (el && value !== undefined) el.value = String(value);
  }
  set('packagePrice', raw.packagePrice);
  set('depositType', raw.depositType === undefined ? 'percent' : raw.depositType);
  set('depositPercent', raw.depositPercent);
  set('depositAmount', raw.depositAmount);
  set('totalPayments', raw.totalPayments);
  set('firstMatchesDeposit', raw.firstMatchesDeposit === undefined ? 'yes' : raw.firstMatchesDeposit);

  ctx.app.calculatePayments();

  return {
    error: miniDom.visibleText(document.getElementById('errorBox1')),
    summary: miniDom.visibleText(document.getElementById('summaryBox1')),
    results: miniDom.visibleText(document.getElementById('resultsBox1'))
  };
}

function bootWeb() {
  var calcSrc = fs.readFileSync(path.join(REPO, 'web/assets/js/calc.js'), 'utf8');
  var appSrc = fs.readFileSync(path.join(REPO, 'web/assets/js/app.js'), 'utf8');
  var html = fs.readFileSync(path.join(REPO, 'web/Webapp.html'), 'utf8');

  var document = miniDom.createDocument();
  idsFromMarkup(html).forEach(function (id) {
    document._register(id, new miniDom.Node('div'));
  });

  var windowStub = {};
  var context = {
    window: windowStub,
    document: document,
    console: console,
    Math: Math,
    Date: Date,
    parseInt: parseInt,
    parseFloat: parseFloat,
    isNaN: isNaN,
    isFinite: isFinite,
    String: String,
    Number: Number,
    Object: Object,
    Array: Array,
    JSON: JSON,
    RegExp: RegExp,
    Error: Error
  };
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);

  vm.runInContext(calcSrc, context, { filename: 'calc.js' });
  /* calc.js is a UMD: in a VM with no `module`, it attaches to globalThis,
     which is the context itself rather than our window stub. app.js reads
     window.TCSCalc, so bridge the two explicitly instead of hoping. */
  var calc = context.TCSCalc || windowStub.TCSCalc;
  if (!calc) throw new Error('render-cards: calc.js did not expose TCSCalc');
  windowStub.TCSCalc = calc;
  vm.runInContext(appSrc, context, { filename: 'app.js' });

  var app = context.window.TCSApp;
  if (!app) throw new Error('render-cards: app.js did not expose TCSApp');
  return { document: document, app: app, calc: calc };
}

/* ---------------------------------------------------------------- HTA ---- */

/* Strip tags from the HTML the HTA assembles, leaving the visible text in
   document order. */
function textFromHtml(html) {
  return String(html)
    .replace(/<[^>]*>/g, '\u0000')
    .split('\u0000')
    .map(function (s) {
      return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .trim();
    })
    .filter(function (s) { return s.length > 0; });
}

function renderHtaCards(count, values) {
  var sandboxLib = require('./hta-sandbox');
  var sandbox = sandboxLib.createSandbox(path.join(REPO, 'TCS V5'));
  return sandbox.renderPackageCards(count, values || {});
}

module.exports = {
  renderWebCards: renderWebCards,
  renderWebRefund: renderWebRefund,
  renderWebPayments: renderWebPayments,
  renderHtaCards: renderHtaCards,
  textFromHtml: textFromHtml
};
