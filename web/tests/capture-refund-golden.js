/*!
 * capture-refund-golden.js - captures the HTA's REAL `calculateRefund` output
 * for every refund parity scenario, so those scenarios keep asserting against
 * the original legacy code after the Refund tab is merged away.
 *
 * WHY A FIXTURE AND NOT A LIVE DIFF
 *
 * Spec item 1 removes the HTA's Refund Calculator tab, which deletes its
 * `calculateRefund`. The 93 refund scenarios would then have nothing to
 * compare against. Diffing the port against `legacy-render.js` is NOT an
 * option: that module calls `TCSCalc.computeRefund` itself, so the comparison
 * would be the port against itself - a tautology that always passes and
 * protects nothing.
 *
 * So the expected values are captured ONCE from an HTA that still has the tab
 * (513f990 or earlier) and committed. After that, any drift in `computeRefund`
 * fails against the legacy original rather than against a copy of itself.
 *
 * USAGE
 *   node web/tests/capture-refund-golden.js <path-to-old-HTA>
 *
 * The HTA path must contain `function calculateRefund`, which this script
 * verifies before writing anything.
 */
'use strict';

var fs = require('fs');
var path = require('path');

var htaPath = process.argv[2];
if (!htaPath) {
  console.error('usage: node web/tests/capture-refund-golden.js <path-to-old-HTA>');
  process.exit(2);
}
if (!fs.existsSync(htaPath)) {
  console.error('no such file: ' + htaPath);
  process.exit(2);
}
if (fs.readFileSync(htaPath, 'utf8').indexOf('function calculateRefund') === -1) {
  console.error('ERROR: ' + htaPath + ' has no calculateRefund.');
  console.error('Point this at an HTA from 513f990 or earlier, before the tab was merged away.');
  process.exit(2);
}

var OUT = path.join(__dirname, 'fixtures', 'refund-golden.json');

/* Reuse the suite's own scenario list by loading parity.test.js with
   checkRefund hijacked, so the captured names match exactly what the suite
   looks up and no scenario can be silently missed. */
var sandboxMod = require('./hta-sandbox.js');
var sandbox = sandboxMod.createSandbox(htaPath);

var captured = {};
var order = [];

global.__CAPTURE_REFUND__ = function (name, raw) {
  if (captured[name]) throw new Error('duplicate refund scenario name: ' + name);
  captured[name] = sandbox.runRefund(raw);
  order.push(name);
};

/* Load the suite with its checkRefund replaced by the capture hook and its
   final process.exit suppressed. */
var suiteSrc = fs.readFileSync(path.join(__dirname, 'parity.test.js'), 'utf8');
var patched = suiteSrc
  .replace(/function checkRefund\(name, raw\) \{[\s\S]*?\n\}/,
           'function checkRefund(name, raw) { global.__CAPTURE_REFUND__(name, raw); }')
  .replace(/function checkPayments\(name, raw\) \{[\s\S]*?\n\}/,
           'function checkPayments(name, raw) {}')
  .replace(/function checkPartial\(name, raw\) \{[\s\S]*?\n\}/,
           'function checkPartial(name, raw) {}')
  /* unit() assertions are irrelevant here and some depend on the new code */
  .replace(/^function unit\(name, fn\) \{/m, 'function unit(name, fn) { return;')
  .replace(/process\.exit\(\d\)/g, 'void 0');

var tmp = path.join(__dirname, '_capture_tmp.js');
fs.writeFileSync(tmp, patched);
try {
  require(tmp);
} finally {
  fs.unlinkSync(tmp);
}

if (!order.length) {
  console.error('ERROR: captured 0 scenarios - the checkRefund hook did not fire.');
  process.exit(1);
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(captured, null, 2) + '\n');

console.log('captured ' + order.length + ' refund scenarios from ' + htaPath);
console.log('wrote ' + OUT);
