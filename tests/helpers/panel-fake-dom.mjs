// tests/helpers/panel-fake-dom.mjs — minimal DOM shared by the panel tests.
//
// Just enough surface for the real HUD modules: classList, dataset (mirrored
// from data-* attributes), writable scrollTop, parent/parentElement, focus()
// with document.activeElement, and contains() so the scroll-preservation code
// can ask "is the focused row inside this scroller?".

export class FakeClassList {
  constructor() { this._s = new Set(); }
  add(...c) { for (const x of c) this._s.add(x); }
  remove(...c) { for (const x of c) this._s.delete(x); }
  contains(c) { return this._s.has(c); }
  toggle(c, force) {
    if (force === undefined) {
      if (this._s.has(c)) { this._s.delete(c); return false; }
      this._s.add(c);
      return true;
    }
    if (force) this._s.add(c); else this._s.delete(c);
    return force;
  }
}

export class FakeEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.classList = new FakeClassList();
    this._text = '';
    this._listeners = {};
    this.scrollTop = 0;
    this.disabled = false;
    this.type = '';
  }
  get parentElement() { return this.parent; }
  set className(v) {
    this._className = String(v);
    this.classList = new FakeClassList();
    for (const c of this._className.split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  get className() { return this._className ?? ''; }
  set textContent(v) {
    this._text = String(v);
    if (v === '') this.children = [];
  }
  get textContent() { return this._text; }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k.startsWith('data-')) {
      const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      this.dataset[key] = String(v);
    }
  }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(c) { c.parent = this; this.children.push(c); return c; }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  insertBefore(node, ref) {
    const i = this.children.indexOf(ref);
    node.parent = this;
    if (i < 0) this.children.push(node);
    else this.children.splice(i, 0, node);
    return node;
  }
  addEventListener(t, fn) { (this._listeners[t] ??= []).push(fn); }
  removeEventListener() {}
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
  click() {
    (this._listeners.click ?? []).forEach((fn) => fn());
    return this;
  }
  querySelector(sel) {
    const cls = String(sel).replace(/^\./, '');
    return find(this, (n) => n !== this
      && typeof n.className === 'string'
      && n.className.split(/\s+/).includes(cls));
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 };
  }
  focus() { globalThis.document.activeElement = this; }
  blur() { if (globalThis.document.activeElement === this) globalThis.document.activeElement = null; }
  contains(node) {
    for (let n = node; n; n = n.parent) if (n === this) return true;
    return false;
  }
  getContext() { return null; }
  get firstChild() { return this.children[0] ?? null; }
}

/** Install the fake document before importing any panel module. */
export function installFakeDom() {
  const doc = {
    activeElement: null,
    createElement: (tag) => new FakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    fullscreenElement: null,
  };
  globalThis.document = doc;
  globalThis.getComputedStyle ??= () => ({ getPropertyValue: () => '' });
  return doc;
}

export const find = (root, pred) => {
  if (pred(root)) return root;
  for (const c of root.children) {
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
};

export const findAll = (root, pred, out = []) => {
  if (pred(root)) out.push(root);
  for (const c of root.children) findAll(c, pred, out);
  return out;
};

export const byTestId = (id) => (n) => n.dataset?.testid === id || n.attributes?.['data-testid'] === id;
