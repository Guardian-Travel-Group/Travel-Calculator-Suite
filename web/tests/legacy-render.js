/*!
 * legacy-render.js - renders the web port's structured results back into the
 * EXACT HTML strings the HTA produced, so parity can be asserted on the full
 * staff-visible output (every summary row, line item, note and error message)
 * rather than on a handful of numbers.
 *
 * Test-only. The shipped UI builds real DOM nodes instead (see app.js).
 */
'use strict';

var TCSCalc = require('../assets/js/calc.js');
var formatMoney = TCSCalc.formatMoney;

/* The PAYMENT tab's summary is a flat list with colon-suffixed labels, and it
   is deliberately untouched - that tab is out of scope. Only the refund
   summary is grouped. */
function summaryRows(rows) {
  return rows.map(function (row) {
    return '<div class="summaryRow"><strong>' + row.label + ':</strong> ' + row.value + '</div>';
  }).join('');
}

/* Mirrors the HTA's GROUPED refund summary: calc.js tags each row with a
   group and both builds render those groups as headings, in row order, with
   no trailing colon on the label. */
function groupedSummaryRows(rows) {
  var out = '';
  var order = [];
  var buckets = {};
  rows.forEach(function (row) {
    var key = row.group || '';
    if (!buckets[key]) { buckets[key] = []; order.push(key); }
    buckets[key].push(row);
  });
  order.forEach(function (key) {
    out += '<div class="summaryGroup">';
    if (key) out += '<h4 class="summaryGroupTitle">' + key + '</h4>';
    out += buckets[key].map(function (row) {
      return '<div class="summaryRow"><strong>' + row.label + '</strong> ' + row.value + '</div>';
    }).join('');
    out += '</div>';
  });
  return out;
}

/* Mirrors app.js exactly: the clamp is written back whenever calc.js reports
   one, regardless of whether the call succeeded. Error paths must therefore
   report the clamped field too, or the harness cannot see a write-back bug on
   an error path. */
function clampedField(reported, rawValue) {
  return (reported !== null && reported !== undefined)
    ? String(reported)
    : String(rawValue);
}

/* [HTA 466-500] */
function renderPayments(raw) {
  var res = TCSCalc.computePayments(raw);
  var field = clampedField(res.clampedPaymentCount, raw.totalPayments);

  if (!res.ok) {
    return { error: res.error, summary: '', results: '', totalPaymentsField: field };
  }

  var results = res.lines.map(function (line) {
    var note = line.adjusted ? ' <span class="adjustedNote">(final adjusted)</span>' : '';
    return '<div class="lineItem"><strong>' + line.label + ':</strong> ' + formatMoney(line.amount) + note + '</div>';
  }).join('');

  return { error: '', summary: summaryRows(res.summary), results: results, totalPaymentsField: field };
}

/* [HTA 568-573] */
function renderRefund(raw, now) {
  var res = TCSCalc.computeRefund(raw, now);
  if (!res.ok) return { error: res.error, summary: '', results: '' };

  var results = '';
  results += '<div class="lineItem"><strong>Refund Due:</strong> ' + formatMoney(res.refund) + '</div>';
  if (res.noRefundDue) {
    results += '<div class="lineItem">No refund is due.</div>';
  }
  results += '<div class="lineItem"><strong>Formula used:</strong> ' + res.formula + '</div>';

  return { error: '', summary: summaryRows(res.summary), results: results };
}

/* [HTA 721-746] */
function renderPartialRefund(raw) {
  /* SINGLE-PACKAGE LAYOUT: the card is not rendered, so neither checkbox
     exists and the price comes from the Receipt details field. The web build's
     readPackageEntries() applies the shared implied rule in exactly this
     situation; reproduce that here so the comparison is like-for-like. */
  if (raw.singlePackageLayout) {
    var implied = TCSCalc.impliedSinglePackageToggles(raw.packageCount);
    raw = {
      packageCount: raw.packageCount,
      tpp: raw.tpp,
      totalPackagePrice: raw.totalPackagePrice,
      amountPaid: raw.amountPaid,
      packages: [{
        price: raw.singlePackagePrice,
        selected: implied ? implied.selected : false,
        hadTpp: implied ? implied.hadTpp : true
      }]
    };
  }
  var res = TCSCalc.computePartialRefund(raw);
  var field = clampedField(res.clampedPackageCount, raw.packageCount);

  if (!res.ok) {
    return { error: res.error, summary: '', results: '', packageCountField: field };
  }

  var results = '';
  res.packages.forEach(function (pkg) {
    if (!pkg.selected) return;
    /* Mirrors the HTA's card: the refund sits beside "Package N", detail
       labels carry no trailing colon, and the Math line closes the card. */
    results += '<div class="lineItem">';
    results += '<strong>Package ' + pkg.number + '</strong> ' + formatMoney(pkg.refund) + '<br />';
    results += 'Package Price ' + formatMoney(pkg.price) + '<br />';
    if (!pkg.hadTpp) {
      results += 'No TPP purchased - this package is not refundable';
    } else {
      results += 'Estimated Paid Toward Package ' + formatMoney(pkg.allocatedPaid) + '<br />';
      results += 'TPP Non-Refundable ' + formatMoney(pkg.tpp) + '<br />';
      results += res.nonRefundPercent + '% Non-Refundable ' + formatMoney(pkg.percentNonRefund) + '<br />';
      results += 'Total Non-Refundable ' + formatMoney(pkg.nonRefundable) + '<br />';
      results += '<span class="adjustedNote">Math: ' + formatMoney(pkg.allocatedPaid) + ' - (' + formatMoney(pkg.tpp) + ' + ' + formatMoney(pkg.percentNonRefund) + ') = ' + formatMoney(pkg.refund) + '</span>';
    }
    results += '</div>';
  });

  if (res.selectedCount === 0) {
    results = '<div class="lineItem">' + res.emptySelectionMessage + '</div>';
  } else if (res.showTotal) {
    results += '<div class="lineItem"><strong>Total Refund Due</strong> ' + formatMoney(res.totalSelectedRefund) + '</div>';
  }

  return { error: '', summary: groupedSummaryRows(res.summary), results: results, packageCountField: field };
}

module.exports = {
  renderPayments: renderPayments,
  renderRefund: renderRefund,
  renderPartialRefund: renderPartialRefund
};
