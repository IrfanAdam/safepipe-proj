import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

/* Ring-2 twin HUD must carry the OSM/ODbL credit: the twin renders 13
 * OSM-derived vector layers (public/data/sangachal-vectors.json, ODbL-1.0).
 * MapLibre's attribution control only covers Esri + Terrarium, so the credit
 * is a permanent HUD furniture row. This test fails if it disappears or is
 * parked behind a popover/hidden modifier. */

register('./css-stub-loader.mjs', import.meta.url);

class FakeClassList {
  constructor() {
    this._s = new Set();
  }
  add(...c) {
    for (const x of c) this._s.add(x);
  }
  remove(...c) {
    for (const x of c) this._s.delete(x);
  }
  toggle(c, force) {
    if (force === undefined) {
      if (this._s.has(c)) {
        this._s.delete(c);
        return false;
      }
      this._s.add(c);
      return true;
    }
    if (force) this._s.add(c);
    else this._s.delete(c);
    return force;
  }
  contains(c) {
    return this._s.has(c);
  }
}

class FakeEl {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.classList = new FakeClassList();
    this._className = '';
    this.textContent = '';
    this._listeners = {};
  }
  set className(v) {
    this._className = v;
    this.classList = new FakeClassList();
    for (const c of String(v).split(/\s+/).filter(Boolean)) this.classList.add(c);
  }
  get className() {
    return this._className;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
  }
  getAttribute(k) {
    return this.attributes[k] ?? null;
  }
  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(n);
  }
  addEventListener(t, fn) {
    (this._listeners[t] ??= []).push(fn);
  }
  removeEventListener() {}
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((c) => c !== this);
      this.parent = null;
    }
  }
}

function find(root, pred) {
  if (pred(root)) return root;
  for (const c of root.children) {
    const hit = find(c, pred);
    if (hit) return hit;
  }
  return null;
}
const byTestId = (id) => (n) => n.attributes?.['data-testid'] === id;
const byClass = (cls) => (n) => n.classList?.contains(cls);

let hud;
let furniture;
before(async () => {
  const g = globalThis;
  g.document = {
    createElement: (tag) => new FakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    fullscreenElement: null,
    activeElement: null,
  };
  g.window = { addEventListener: () => {}, removeEventListener: () => {} };
  furniture = await import('../src/ring2/hud-furniture.js');
  hud = await import('../src/ring2/hud.js');
});

describe('ring2 twin HUD — OSM/ODbL attribution', () => {
  it('exports the ODbL credit string', () => {
    assert.match(furniture.OSM_ATTRIB, /© OpenStreetMap contributors/);
    assert.match(furniture.OSM_ATTRIB, /ODbL/);
  });

  it('mounts a visible © OpenStreetMap contributors row in the sector block', () => {
    const container = new FakeEl('div');
    const h = hud.buildRingHud(container);
    const root = container.children[0];
    const attrib = find(root, byTestId('ops-hud-attrib'));
    assert.ok(attrib, 'attribution node mounted');
    assert.ok(attrib.classList.contains('ops-hud__attrib'), 'shares the HUD credit class');
    assert.match(attrib.textContent, /© OpenStreetMap contributors/);
    assert.match(attrib.textContent, /ODbL/);
    assert.ok(!attrib.classList.contains('ops-hud__attrib--hidden'), 'credit is not hidden');
    // Lives in the always-on sector block, not inside a popover/panel.
    const sector = find(root, byClass('ops-hud__sector'));
    assert.ok(sector, 'sector block mounted');
    let p = attrib.parent;
    let insideSector = false;
    while (p) {
      if (p === sector) {
        insideSector = true;
        break;
      }
      p = p.parent;
    }
    assert.equal(insideSector, true, 'credit sits inside .ops-hud__sector');
    h.dispose();
  });

  it('credit survives opening/closing every popover', () => {
    const container = new FakeEl('div');
    const h = hud.buildRingHud(container);
    const root = container.children[0];
    const attrib = find(root, byTestId('ops-hud-attrib'));
    const click = (aria) => {
      const b = find(
        root,
        (n) => n.tagName === 'BUTTON' && n.attributes?.['aria-label'] === aria,
      );
      assert.ok(b, `button ${aria} mounted`);
      b._listeners.click.forEach((fn) => fn());
    };
    click('Legend: infrastructure hatch types');
    click('Shortcuts and controls');
    click('Display settings: overlay, sound');
    click('Camera controls: aperture, zoom, focus (F)');
    h.closePopovers();
    assert.ok(!attrib.classList.contains('ops-hud__attrib--hidden'), 'still visible');
    assert.match(attrib.textContent, /© OpenStreetMap contributors/);
    h.dispose();
    assert.equal(container.children.length, 0, 'dispose removes the HUD root');
  });

  it('CSS rule is token-only (no raw hex/rgb/hsl)', () => {
    const css = readFileSync(new URL('../src/ops3d/hud.css', import.meta.url), 'utf8');
    const m = css.match(/\.ops-hud__attrib\s*\{([^}]*)\}/);
    assert.ok(m, '.ops-hud__attrib rule present in hud.css');
    const body = m[1];
    assert.match(body, /font-size:\s*var\(--ops-fs-sm\)/, 'font size from token');
    assert.doesNotMatch(body, /#[0-9a-fA-F]{3,8}\b/, 'no raw hex');
    assert.doesNotMatch(body, /\b(rgb|rgba|hsl|hsla)\(/, 'no raw colour function');
  });
});
