// tests/patterns-integration.test.js — Task 5 integration: the 5 pattern
// screens render off Plan A components + Plan C logic, _shim.js is gone.
// Render assertions run through a minimal fake root (innerHTML capture +
// querySelector stubs); behavior values are asserted through the same logic
// functions the screens now call, over the same fixture data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

register('./css-stub-loader.mjs', import.meta.url);

const { renderOperations } = await import('../src/patterns/operations.js');
const { renderWorkforce } = await import('../src/patterns/workforce.js');
const { renderRecord, pipSectionCount } = await import('../src/patterns/record.js');
const {
  renderCRM, renderFAC, renderEquipments, renderAnnuals, renderDevices,
  renderValveBox, renderMappingForm, renderReports, renderWOForm,
  recordSectionCount,
} = await import('../src/patterns/records.js');
const {
  renderOpsConstruction, renderOpsImp, renderQuestionnairePipeline,
  renderAcsEdit, renderViEdit, renderConstructionEdit, renderMocDescrip,
  renderLegendOverlay, renderGenericModal, renderCalendarPopover,
} = await import('../src/patterns/variants.js');
const { woProgress, dueInDays } = await import('../src/logic/workorders.js');
const { filterStaff } = await import('../src/logic/workforce.js');
const { answerQuestionnaire, getForm } = await import('../src/logic/inspections.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const fx = JSON.parse(readFileSync(join(ROOT, 'src/data/fixtures.json'), 'utf8'));
const vfx = JSON.parse(readFileSync(join(ROOT, 'src/data/variants-fixtures.json'), 'utf8'));
const rfx = JSON.parse(readFileSync(join(ROOT, 'src/data/records-fixtures.json'), 'utf8'));
const allFx = { ...fx, ...vfx, ...rfx };
const srcOf = (rel) => readFileSync(join(ROOT, rel), 'utf8');

/* Minimal fake DOM: captures innerHTML; stubs traversal/listeners so every
 * render path executes end-to-end without a browser. */
class FakeEl {
  constructor() {
    this.innerHTML = '';
    this.textContent = '';
    this.value = '';
    this.selectionStart = 0;
    this.dataset = {};
    this.style = {};
    this._children = new Map();
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  setAttribute() {}
  addEventListener() {}
  focus() {}
  setSelectionRange() {}
  querySelector(sel) {
    if (!this._children.has(sel)) this._children.set(sel, new FakeEl());
    return this._children.get(sel);
  }
  querySelectorAll() { return []; }
  /* Rendered markup lives in stub children (no HTML parser); collect the
   * whole subtree for assertions. */
  collect() {
    let out = this.innerHTML;
    for (const c of this._children.values()) out += c.collect();
    return out;
  }
}
const render = (fn, fix = allFx) => {
  const root = new FakeEl();
  fn(root, fix);
  return root.collect();
};
const count = (html, re) => (html.match(re) || []).length;

describe('task-05 integration — shim is gone', () => {
  it('_shim.js deleted from src/patterns', () => {
    assert.equal(existsSync(join(ROOT, 'src/patterns/_shim.js')), false);
  });

  it('no pattern, test, or shell file references _shim', () => {
    for (const rel of ['src/patterns/operations.js', 'src/patterns/workforce.js',
      'src/patterns/record.js', 'src/patterns/records.js', 'src/patterns/variants.js',
      'src/app.js', 'src/patterns/router.js', 'index.html']) {
      assert.ok(!srcOf(rel).includes('_shim'), `${rel} must not reference _shim`);
    }
  });

  it('screens import Plan A components directly', () => {
    assert.ok(srcOf('src/patterns/operations.js').includes("from '../components/tag.js'"));
    assert.ok(srcOf('src/patterns/operations.js').includes("from '../components/tab.js'"));
    assert.ok(srcOf('src/patterns/workforce.js').includes("from '../components/list-row.js'"));
    assert.ok(srcOf('src/patterns/workforce.js').includes("from '../components/tab.js'"));
    assert.ok(srcOf('src/patterns/record.js').includes("from '../components/card.js'"));
    assert.ok(srcOf('src/patterns/records.js').includes("from '../components/card.js'"));
    assert.ok(srcOf('src/patterns/variants.js').includes("from '../components/tag.js'"));
    assert.ok(srcOf('src/patterns/variants.js').includes("from '../components/card.js'"));
  });

  it('screens import Plan C logic directly', () => {
    assert.ok(srcOf('src/patterns/operations.js').includes("from '../logic/workorders.js'"));
    assert.ok(srcOf('src/patterns/workforce.js').includes("from '../logic/workforce.js'"));
    assert.ok(srcOf('src/patterns/variants.js').includes("from '../logic/inspections.js'"));
  });
});

describe('operations — logic-backed progress + due', () => {
  const html = () => render(renderOperations);

  it('renders WO title, system, status, county, last-inspected', () => {
    const h = html();
    for (const s of ['Pipeline Patrol Main Pipe', 'Nueces Bay Pipeline System',
      'In progress', 'San Patricio County, Texas', 'Last inspected on 12th Sep, 2021']) {
      assert.ok(h.includes(s), `missing ${s}`);
    }
  });

  it('equipment pill matches woProgress over the same fixture WO', () => {
    const p = woProgress({ equipment: allFx.workOrders[0].equipment });
    assert.deepEqual(p, { checked: 0, total: 3, percent: 0 });
    assert.ok(html().includes(`${p.checked} of ${p.total} ready`), 'pill shows logic progress');
  });

  it('due strings match dueInDays over the same fixture WO', () => {
    assert.equal(dueInDays(allFx.workOrders[0]), 23);
    assert.ok(html().includes('Due in 23 days'));
  });

  it('pill + tabs render via real components with legacy hooks', () => {
    const h = html();
    assert.ok(h.includes('spc-tag'), 'Tag component markup');
    assert.ok(h.includes('sp-pill'), 'legacy pill class kept');
    assert.equal(count(h, /data-tab="\d"/g), 5, 'five indexed tabs');
    assert.ok(h.includes('aria-selected="true"'), 'active tab marked');
  });

  it('equipment rows render with data-eq hooks', () => {
    const h = html();
    for (const e of ['Gas Leak detector', 'Pressure gauge', 'Voltmeter']) {
      assert.ok(h.includes(e), `missing equipment ${e}`);
    }
    assert.equal(count(h, /data-eq="\d"/g), 3);
  });
});

describe('workforce — filterStaff search + ListRow rows', () => {
  const html = () => render(renderWorkforce);

  it('renders header, staff names, fig-verbatim workload strings', () => {
    const h = html();
    assert.ok(h.includes('All the Workforce'));
    assert.ok(h.includes('Seeing all 423 staff'));
    assert.ok(h.includes('Raymond Rangel'));
    assert.ok(h.includes('In progress 3 WOs, 32 tasks'));
  });

  it('member rows use ListRow inside legacy .sp-member[data-member] hooks', () => {
    const h = html();
    assert.ok(h.includes('spc-list-row'), 'ListRow component markup');
    assert.ok(h.includes('data-member="Raymond Rangel"'));
  });

  it('profile pills use Tag, tabs indexed', () => {
    const h = html();
    assert.ok(h.includes('OQ valid'));
    assert.ok(h.includes('spc-tag'));
    assert.equal(count(h, /data-tab="\d"/g), 4);
  });

  it('filterStaff parity on fixture staff: name/role queries match legacy filter', () => {
    const legacy = (f) => allFx.staff.filter(m => (m.name + m.role).toLowerCase().includes(f.toLowerCase()));
    for (const f of ['raymond', 'repair', 'maria']) {
      assert.equal(filterStaff(allFx.staff, { query: f }).length, legacy(f).length, `query ${f}`);
    }
    assert.equal(filterStaff(allFx.staff, { query: '' }).length, allFx.staff.length);
    assert.equal(filterStaff(allFx.staff, { query: 'zzz-no-such-member' }).length, 0);
  });
});

describe('record — Card sections, all 14 present', () => {
  const html = () => render(renderRecord);

  it('all 14 fig section titles render', () => {
    const h = html();
    const titles = ['Correspondence', 'Right of Way and Permits', 'Inspection Team',
      'Joining', 'Drawings and Design', 'Material Test Reports', 'Welding',
      'Nondestructive Testing', 'As-Built Data', 'Map of the pipeline system',
      'HCA Mapping', 'Drug &amp; Alcohol Sup Training', 'Additional Documentation', 'Completion'];
    for (const t of titles) assert.ok(h.includes(t), `missing section ${t}`);
    assert.ok(!h.includes('Drug & Alcohol'), 'ampersand is entity-escaped by Card');
  });

  it('sections render as Card components (14 cards)', () => {
    assert.equal(count(html(), /spc-card-title/g), 14);
  });

  it('tab strip indexed with fact-sheet default', () => {
    const h = html();
    assert.equal(count(h, /data-tab="\d"/g), 5);
    assert.ok(h.includes('Fact sheet'));
  });
});

describe('records — fact sheets + WO forms', () => {
  const sheets = [renderCRM, renderFAC, renderEquipments, renderAnnuals,
    renderDevices, renderValveBox, renderMappingForm, renderReports];

  it('every fact-sheet screen renders sections as Cards with indexed tabs', () => {
    for (const fn of sheets) {
      const h = render(fn);
      assert.ok(h.includes('spc-card'), `${fn.name} uses Card`);
      assert.ok(count(h, /data-tab="\d"/g) >= 1, `${fn.name} has indexed tabs`);
      assert.ok(count(h, /spc-card-title/g) >= 1, `${fn.name} has sections`);
    }
  });

  it('CRM record keeps 14 sections', () => {
    assert.equal(count(render(renderCRM), /spc-card-title/g), 14);
  });

  it('WO form renders known form, case-insensitive; unknown form message', () => {
    const root = new FakeEl();
    renderWOForm(root, allFx, 'PMP');
    assert.ok(root.innerHTML.includes('data-form="PMP"'));
    const lower = new FakeEl();
    renderWOForm(lower, allFx, 'pmp');
    assert.ok(lower.innerHTML.includes('data-form="PMP"'), 'case-insensitive key match');
    const unknown = new FakeEl();
    renderWOForm(unknown, allFx, 'NOPE');
    assert.ok(unknown.innerHTML.includes('Unknown form'));
  });
});

describe('variants — components + inspections logic', () => {
  it('construction phases render as Tag pills with indexed tabs', () => {
    const h = render(renderOpsConstruction);
    assert.ok(h.includes('spc-tag'), 'phase pills via Tag');
    assert.ok(h.includes('spc-tab'));
    assert.equal(count(h, /data-tab="\d"/g), 5);
  });

  it('IMP mitigations render as Card; HCA pills via Tag', () => {
    const h = render(renderOpsImp);
    assert.ok(h.includes('spc-card'), 'mitigations via Card');
    assert.ok(h.includes('HCA'));
    assert.ok(h.includes('spc-tag'));
  });

  it('questionnaire counts come from answerQuestionnaire over the fixture form', () => {
    const formId = allFx.questionnaire.formId;
    assert.ok(getForm(formId), `fixture form ${formId} exists in FORMS`);
    const res = answerQuestionnaire(formId, {});
    assert.equal(res.answered, 0);
    const h = render(renderQuestionnairePipeline);
    assert.ok(h.includes(`0 of ${res.total} answered`));
    assert.ok(h.includes('Progress 0%'));
    assert.ok(h.includes('When was your last Pipeline Patrol'));
  });

  it('MOC description renders 3 Cards; calendar confirms selected date', () => {
    const m = render(renderMocDescrip);
    assert.equal(count(m, /spc-card-title/g), 3);
    const c = render(renderCalendarPopover);
    assert.ok(c.includes(`Confirm ${allFx.calendar.selected}`));
    assert.ok(c.includes('spc-tag'));
  });

  it('edit screens, legend, and modal render without errors or undefined', () => {
    for (const fn of [renderAcsEdit, renderViEdit, renderConstructionEdit,
      renderLegendOverlay, renderGenericModal]) {
      const h = render(fn);
      assert.ok(h.length > 50, `${fn.name} renders`);
      assert.ok(!h.includes('undefined'), `${fn.name} has no undefined holes`);
    }
  });
});
