/* Browse unbound designs. Only the normal lab editor can save one. */
function blueprintCard(item) {
  const {id,category,design,summary,guidance} = item;
  const {machines,name} = design;
  const total = key => machines.reduce((sum,m) => sum + m.settings[key],0);
  const image = {'Active Directory':'topology','Web & data':'data-services',Windows:'machines',Linux:'scripts'}[category] || 'labs';
  const system = m => m.os === 'windows' ? 'Windows Server' : linuxNames[m.os];
  const sources = [...new Set(machines.map(m => system(m) + (m.source.kind === 'cloud' ? ' cloud image' : ' ISO')))];
  if (machines.some(m => m.os === 'windows')) sources.push('VirtIO ISO');
  const role = m => '<li><strong>' + esc(m.key) + '</strong> · ' + esc(system(m)) +
    (m.after.length ? ' · after ' + esc(m.after.join(', ')) : '') +
    '<small>' + m.settings.cores + ' vCPU · ' + m.settings.memory/1024 + ' GiB RAM · ' + m.settings.disk + ' GiB disk' +
    (m.checks?.length ? ' · ' + m.checks.length + (m.checks.length === 1 ? ' check' : ' checks') : '') + '</small></li>';
  return '<article class="blueprint-card"><header><div><small>' + esc(category) + '</small><h2>' + esc(name) +
    '</h2></div>' + workspaceArtwork(image,'blueprint-art') + '</header><p>' + esc(summary) + '</p>' +
    '<div class="blueprint-totals"><strong>' + machines.length + (machines.length === 1 ? ' VM' : ' VMs') +
    '</strong><span>' + total('memory')/1024 + ' GiB RAM</span><span>' + total('disk') + ' GiB disk</span></div>' +
    '<details><summary>Setup details</summary><ul>' + machines.map(role).join('') +
    '</ul><p><strong>Needs</strong> ' + esc(sources.join(', ')) + '.</p><p>' + esc(guidance) + '</p></details>' +
    '<button type="button" data-blueprint="' + esc(id) + '" aria-label="Use blueprint · ' + esc(name) +
    '">Use blueprint <span class="bi bi-arrow-right" aria-hidden="true"></span></button></article>';
}

async function showBlueprints(library) {
  library.setAttribute('aria-label','Lab blueprints');
  library.innerHTML = '<div class="lab-list-message" role="status">Loading blueprints…</div>';
  const loading = library.firstElementChild;
  let entries;
  try {
    entries = await api('simple/labs/blueprints');
    if (!Array.isArray(entries) || !entries.length) throw Error('No blueprints are available.');
  } catch (error) {
    if (!loading.isConnected) return;
    loading.setAttribute('role','alert');
    loading.textContent = error.message + ' ';
    loading.append(buildButton('Retry',() => showBlueprints(library)));
    return;
  }
  if (!loading.isConnected) return;
  const categories = [...new Set(entries.map(b => b.category))];
  library.innerHTML = '<div class="blueprint-intro"><p>Start with an editable design. Choose storage, media and logins at setup.</p>' +
    '<a href="#media">Find installers <span class="bi bi-arrow-right" aria-hidden="true"></span></a></div>' +
    '<div class="blueprint-filters"><label><span class="bi bi-search" aria-hidden="true"></span>' +
    '<input type="search" aria-label="Search blueprints" placeholder="Search by name, OS or software"></label>' +
    '<select aria-label="Blueprint category"><option value="">All categories</option>' +
    categories.map(name => '<option>' + esc(name) + '</option>').join('') + '</select>' +
    '<select aria-label="Total memory"><option value="">Any memory</option><option value="2">Up to 2 GiB</option>' +
    '<option value="4">Up to 4 GiB</option><option value="8">Up to 8 GiB</option></select>' +
    '<span role="status"></span></div><div class="blueprint-grid"></div>';
  const search = library.querySelector('input');
  const [category,ram] = library.querySelectorAll('select');
  const grid = library.querySelector('.blueprint-grid');
  function draw() {
    const words = search.value.toLowerCase().trim().split(/\s+/);
    const matches = entries.filter(item => {
      if (category.value && category.value !== item.category) return false;
      const {machines,name} = item.design;
      if (ram.value && machines.reduce((sum,m) => sum + m.settings.memory,0) > Number(ram.value)*1024) return false;
      const text = [name,item.category,item.summary,item.guidance,...machines.map(m =>
        [m.os,m.key,...m.tasks.flatMap(step => [step.id,...Object.values(step.params).map(taskValueText)])].join(' '))].join(' ').toLowerCase();
      return words.every(word => text.includes(word));
    });
    library.querySelector('[role=status]').textContent = matches.length + ' of ' + entries.length;
    grid.innerHTML = matches.map(blueprintCard).join('') ||
      '<div class="lab-list-empty"><h2>No matching blueprints</h2><button type="button" data-reset>Clear filters</button></div>';
  }
  search.oninput = category.onchange = ram.onchange = draw;
  grid.onclick = event => {
    if (event.target.closest('[data-reset]')) {
      search.value = category.value = ram.value = '';
      draw(); search.focus();
      return;
    }
    const button = event.target.closest('[data-blueprint]');
    if (!button) return;
    const starter = entries.find(item => item.id === button.dataset.blueprint).design;
    openLabDesigner(null,null,null,structuredClone(starter));
  };
  draw();
}
