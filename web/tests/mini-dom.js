/*!
 * mini-dom.js - a DOM small enough to run the web build's real UI code.
 *
 * WHY THIS EXISTS
 *
 * build-parity.test.js originally compared SOURCE text: it regexed <label>,
 * <button>, hint spans and headings out of the markup. Every user-visible
 * string that is ASSEMBLED AT RUNTIME was therefore invisible to it - the
 * per-package card labels are built with createTextNode in app.js and with
 * string concatenation in the HTA, so neither appears in any markup file.
 * A real divergence ("Had TPP" vs "This package had TPP") sat under a green
 * gate because of it.
 *
 * Enumerating more literals just moves that boundary. The fix is to RENDER
 * the card from both builds and diff the text an operator would actually
 * read. The HTA side already runs in hta-sandbox.js; this module gives the
 * web side the same treatment by providing the (small) DOM surface app.js
 * uses: createElement, createTextNode, appendChild, removeChild,
 * textContent, className, value, checked, style, addEventListener,
 * querySelectorAll('input[type="text"]') and getElementById.
 *
 * It is deliberately NOT a general DOM. It implements exactly what app.js
 * touches, and throws on anything it does not understand, so this file can
 * never silently return an empty string and make the gate look green.
 */
'use strict';

function Node(tag) {
  this.tagName = String(tag || '').toUpperCase();
  this.childNodes = [];
  this.parentNode = null;
  this.attributes = {};
  this.style = {};
  this.className = '';
  this._id = '';
  this._doc = null;
  this.value = '';
  this.checked = false;
  this.type = '';
  this.htmlFor = '';
  this.inputMode = '';
  this.autocomplete = '';
  this._listeners = {};
  this._text = null;
}

/* Assigning .id must make the node findable by getElementById, exactly as in a
   real DOM. The per-package card inputs are created at runtime and given ids
   that way; without this, prices read back as empty and every comparison
   built on them is vacuous. */
Object.defineProperty(Node.prototype, 'id', {
  get: function () { return this._id; },
  set: function (v) {
    this._id = String(v);
    if (this._doc) this._doc._register(this._id, this);
  }
});

Object.defineProperty(Node.prototype, 'firstChild', {
  get: function () { return this.childNodes.length ? this.childNodes[0] : null; }
});

Object.defineProperty(Node.prototype, 'textContent', {
  get: function () {
    if (this._text !== null) return this._text;
    return this.childNodes.map(function (c) { return c.textContent; }).join('');
  },
  set: function (v) {
    this.childNodes = [];
    this._text = String(v);
  }
});

Node.prototype.appendChild = function (child) {
  /* Setting textContent then appending is a real pattern in app.js; keep the
     text as a child so ordering is preserved rather than silently dropped. */
  if (this._text !== null) {
    var t = new Node('#text');
    t._text = this._text;
    this._text = null;
    this.childNodes.push(t);
  }
  child.parentNode = this;
  this.childNodes.push(child);
  return child;
};

Node.prototype.removeChild = function (child) {
  var i = this.childNodes.indexOf(child);
  if (i !== -1) this.childNodes.splice(i, 1);
  child.parentNode = null;
  /* Detached nodes must stop being findable, or a card removed by clear()
     would leave its inputs resolvable and the next render would read stale
     values. Real DOMs behave this way; a test DOM that does not would hide
     exactly the bugs this gate exists to catch. */
  (function unregister(n) {
    if (n._doc && n._id) n._doc._unregister(n._id);
    n.childNodes.forEach(unregister);
  }(child));
  return child;
};

Node.prototype.addEventListener = function (type, fn) {
  (this._listeners[type] = this._listeners[type] || []).push(fn);
};

Node.prototype.setAttribute = function (k, v) { this.attributes[k] = String(v); };
Node.prototype.getAttribute = function (k) {
  return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
};
Node.prototype.removeAttribute = function (k) { delete this.attributes[k]; };
Node.prototype.hasAttribute = function (k) {
  return Object.prototype.hasOwnProperty.call(this.attributes, k);
};
/* app.js toggles a couple of classes on tab buttons. */
Node.prototype.focus = function () { /* no-op */ };

/* Only the selector app.js actually uses. Anything else throws rather than
   quietly returning [], which would make a comparison vacuously pass. */
Node.prototype.querySelectorAll = function (selector) {
  if (selector !== 'input[type="text"]') {
    throw new Error('mini-dom: unsupported selector ' + selector);
  }
  var out = [];
  (function walk(n) {
    n.childNodes.forEach(function (c) {
      if (c.tagName === 'INPUT' && c.type === 'text') out.push(c);
      walk(c);
    });
  }(this));
  return out;
};

/* Visible text, in document order, as an operator would read it. Input values
   are not text; labels, spans and divs are. */
function visibleText(node) {
  var out = [];
  (function walk(n) {
    if (n._text !== null && n.tagName === '#text') {
      var s = n._text.trim();
      if (s) out.push(s);
      return;
    }
    if (n._text !== null) {
      var t = n._text.trim();
      if (t) out.push(t);
      return;
    }
    n.childNodes.forEach(walk);
  }(node));
  return out;
}

function createDocument() {
  var byId = {};

  var document = {
    readyState: 'complete',
    documentElement: {
      style: {},
      clientWidth: 1200,
      clientHeight: 900,
      setAttribute: function (k, v) { this[k] = String(v); },
      getAttribute: function (k) { return this[k] === undefined ? null : this[k]; }
    },
    body: { style: {}, className: '' },
    createElement: function (tag) {
      var n = new Node(tag);
      n._doc = document;
      return n;
    },
    createTextNode: function (text) {
      var n = new Node('#text');
      n._doc = document;
      n._text = String(text);
      return n;
    },
    getElementById: function (id) {
      return Object.prototype.hasOwnProperty.call(byId, id) ? byId[id] : null;
    },
    addEventListener: function () { /* DOMContentLoaded never fires here */ },
    _register: function (id, node) {
      node._id = id;
      node._doc = document;
      byId[id] = node;
      return node;
    },
    _unregister: function (id) { delete byId[id]; },
    _ids: function () { return Object.keys(byId); }
  };

  return document;
}

module.exports = {
  Node: Node,
  createDocument: createDocument,
  visibleText: visibleText
};
