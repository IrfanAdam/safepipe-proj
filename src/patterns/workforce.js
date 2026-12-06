import { Tag } from '../components/tag.js';
import { Tab } from '../components/tab.js';
import { ListRow } from '../components/list-row.js';
import { filterStaff } from '../logic/workforce.js';

/* Task 5 integration: member rows via Plan A ListRow, tabs/pills via Tab/Tag,
 * search via Plan C filterStaff. Legacy hooks preserved: .sp-member wrapper
 * with data-member, .sp-tabs wrapper with data-tab index, .sp-pill class.
 * Workload display keeps fixture values (fig-verbatim "In progress N WOs,
 * M tasks"); directory search is logic-backed. */

function pill(text, kind = '') {
  return Tag({ label: String(text), tone: kind || 'neutral' })
    .replace('class="spc-tag', `class="sp-pill ${kind} spc-tag`.replace('  ', ' '));
}

function tabStrip(tabs, active = 0) {
  return `<div class="sp-tabs" role="tablist">${tabs.map((t, i) =>
    Tab({ label: t, selected: i === active })
      .replace('data-tab data-variant', `data-tab="${i}" data-variant`)).join('')}</div>`;
}

function memberRow(m) {
  return `<div class="sp-member" data-member="${m.name}">
    <span class="sp-avatar" aria-hidden="true"></span>
    ${ListRow({ title: m.name, meta: `${m.role} · ${m.location}`, chips: [`In progress ${m.workload.wos} WOs, ${m.workload.tasks} tasks`], trailing: '' })}
  </div>`;
}

export function renderWorkforce(root, fx) {
  const total = fx.staffTotal;
  let active = fx.staff[0];
  root.innerHTML = `
  <div class="sp-wf">
    <div class="sp-wf-list">
      <h2>All the Workforce</h2><p class="sp-meta">Seeing all ${total} staff</p>
      <div class="sp-cards4">${['Crew', 'OQ valid', 'On shift', 'Attention'].map(c => `<div class="sp-cat">${c}</div>`).join('')}</div>
      <div class="sp-searchrow"><input id="wf-q" placeholder="Search the members" aria-label="Search the members" />
        <button title="Filter">⧩</button><button title="Sort">⇅</button><button title="View">▦</button></div>
      <div class="sp-chips">${['All', 'Repair', 'Survey', 'Inspection', 'Patrol'].map((c, i) =>
        `<button class="sp-chip" aria-pressed="${i === 0}">${c}</button>`).join('')}</div>
      <div class="sp-members" id="wf-members"></div>
    </div>
    <aside class="sp-profile" aria-label="Staff profile"><div id="wf-profile"></div>
      ${tabStrip(['History', 'Work orders', 'Certs', 'Notes'], 0)}
      <div class="sp-pane" id="wf-tabpane">History — assignments and evaluations.</div></aside>
  </div>`;
  const membersEl = root.querySelector('#wf-members');
  const profileEl = root.querySelector('#wf-profile');
  const q = root.querySelector('#wf-q');
  function drawList(filter = '') {
    const list = filterStaff(fx.staff, { query: filter });
    membersEl.innerHTML = list.map(memberRow).join('') || '<p class="sp-meta">No members match.</p>';
    // ListRow titles render as anchors — keep row clicks in-app, never navigating.
    membersEl.querySelectorAll('.spc-list-row-title').forEach(a => a.addEventListener('click', (e) => e.preventDefault()));
    membersEl.querySelectorAll('.sp-member').forEach(el => el.addEventListener('click', () => {
      active = fx.staff.find(m => m.name === el.dataset.member);
      membersEl.querySelectorAll('.sp-member').forEach(x => x.classList.toggle('sel', x === el));
      drawProfile();
    }));
    membersEl.querySelector(`[data-member="${active.name}"]`)?.classList.add('sel');
  }
  function drawProfile() {
    profileEl.innerHTML = `<div class="sp-prof-top"><span class="sp-sq"></span><span class="sp-sq"></span></div>
      <div class="sp-prof-photo"><span class="sp-avatar big"></span>${pill('OQ valid', '')}</div>
      <div class="sp-prof-id">
      <h2>${active.name}</h2><p class="sp-meta">${active.certs} Certificates · ${active.location}</p>
      <p>${pill('OQ valid', '')} ${pill('Available', '')}</p>
      <p class="sp-meta">${active.exp} · ${active.role}</p>
      <p class="sp-member-work">In progress ${active.workload.wos} WOs, ${active.workload.tasks} tasks</p></div>`;
  }
  q.addEventListener('input', () => drawList(q.value));
  const panes = ['History — assignments and evaluations.', 'Work orders — current queue.', 'Certs — OQ register.', 'Notes — supervisor notes.'];
  root.querySelectorAll('.sp-profile .sp-tabs button').forEach(b => b.addEventListener('click', () => {
    root.querySelectorAll('.sp-profile .sp-tabs button').forEach(x => x.setAttribute('aria-selected', String(x === b)));
    root.querySelector('#wf-tabpane').textContent = panes[+b.dataset.tab];
  }));
  drawList(); drawProfile();
}
