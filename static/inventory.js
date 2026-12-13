/* Inventory reads the lightweight resource feed. Only ordinary QEMU VMs may be selected. */
const machineFilters = {query:'',status:'all',sort:'name',selected:new Map()};
const machineKey = guest => guest.node+':'+guest.vmid;
const machineName = guest => guest.name || (guest.type==='lxc'?'CT ':'VM ')+guest.vmid;
const guestTags = guest => String(guest.tags||'').split(/[;,\s]+/).filter(Boolean);
const inventoryNumber = new Intl.NumberFormat(undefined,{maximumFractionDigits:1});
const inventoryNames = new Intl.Collator(undefined,{numeric:true});

function resetMachineFilters(){
  machineFilters.query='';
  machineFilters.status='all';
  machineFilters.sort='name';
  machineFilters.selected.clear();
}

function inventorySize(value){
  if(!Number.isFinite(value)||value<0)return '—';
  const exponent=value>=2**40?40:value>=2**30?30:20;
  return inventoryNumber.format(value/2**exponent)+' '+({40:'TiB',30:'GiB',20:'MiB'})[exponent];
}

function upFor(seconds){
  if(!(seconds>0))return '';
  const hours=Math.floor(seconds/3600);
  return hours>=24?Math.floor(hours/24)+'d '+hours%24+'h':hours?hours+'h '+Math.floor(seconds%3600/60)+'m':
    seconds<60?'<1 min':Math.floor(seconds/60)+'m';
}

function usageFraction(resource,metric){
  if(!Number.isFinite(resource[metric])||resource[metric]<0)return null;
  const total=metric==='cpu'?1:resource['max'+metric];
  return total>0?resource[metric]/total:null;
}

function usageSummary(row,metric,label){
  const fraction=row?usageFraction(row,metric):null;
  const percent=fraction==null?'—':Math.round(fraction*100)+'%';
  let detail='Reading unavailable';
  if(fraction!=null){
    detail=metric==='cpu'?(row.maxcpu?row.maxcpu+' CPUs':'Load')+' · '+row.node:
      inventorySize(Math.max(0,row['max'+metric]-row[metric]))+' free · '+(row.storage||row.node);
  }
  const icon={cpu:'cpu',mem:'memory',disk:'hdd-stack'}[metric];
  return '<div class="capacity-summary metric-'+metric+'"><div><strong><span class="bi bi-'+icon+'" aria-hidden="true"></span>'+label+'</strong><b>'+percent+'</b></div>'+
    (fraction==null?'<span class="meter-unavailable" aria-hidden="true"></span>':
      '<meter min="0" max="1" value="'+Math.min(fraction,1)+'" aria-label="'+label+' used" aria-valuetext="'+percent+'"></meter>')+
    '<small>'+esc(detail)+'</small></div>';
}

function renderCapacity(nodes){
  const box=$('#inventory-capacity');
  const online=nodes.filter(n=>n.status==='online');
  const stores=state.resources.filter(r=>r.type==='storage');
  const disks=stores.filter(r=>r.content?.split(',').includes('images')&&
    online.some(n=>n.node===r.node)&&['available','online','active'].includes(r.status));
  const busiest=(rows,key)=>rows.filter(r=>usageFraction(r,key)!=null)
    .sort((a,b)=>usageFraction(b,key)-usageFraction(a,key))[0];
  const cpu=usageSummary(busiest(online,'cpu'),'cpu',online.length>1?'Busiest CPU':'CPU');
  const memory=usageSummary(busiest(online,'mem'),'mem',online.length>1?'Fullest RAM':'RAM');
  const storage=usageSummary(busiest(disks,'disk'),'disk',disks.length>1?'Fullest VM storage':'VM storage');
  const heading=box.querySelector('summary');
  const offline=nodes.length-online.length;
  heading.innerHTML=cpu+memory+storage+'<span class="capacity-toggle"><span>Capacity</span>'+
    '<span class="bi bi-chevron-down" aria-hidden="true"></span></span>'+
    (offline?'<span class="inventory-offline">'+offline+(offline===1?' node is':' nodes are')+' offline or unavailable.</span>':'');
  const details=box.querySelector('.capacity-details');
  details.innerHTML=nodes.map(n=>{
    const available=n.status==='online';
    const cpu=available?usageFraction(n,'cpu'):null;
    const used=(r,key)=>usageFraction(r,key)==null?'Unavailable':
      inventorySize(r[key])+' of '+inventorySize(r['max'+key])+' used · '+inventorySize(Math.max(0,r['max'+key]-r[key]))+' free';
    const storageRows=stores.filter(s=>s.node===n.node).map(s=>{
      const readable=available&&['available','online','active'].includes(s.status);
      return '<li><strong>'+esc(s.storage)+(s.shared?' · Shared':'')+'</strong><span>'+esc(readable?used(s,'disk'):'Unavailable')+
        '</span><small>'+esc((s.content||'').replaceAll(',',', '))+'</small></li>';
    }).join('');
    return '<section><h3>'+esc(n.node)+' <small>'+esc(n.status)+(available&&n.uptime?' · Up '+esc(upFor(n.uptime)):'')+'</small></h3>'+
      (available?'<p>CPU '+(cpu==null?'unavailable':Math.round(cpu*100)+'%')+' · RAM '+esc(used(n,'mem'))+'</p>':'')+
      (storageRows?'<ul>'+storageRows+'</ul>':'')+'</section>';
  }).join('')+'<p>Metrics come from the latest inventory refresh. Shared storage can appear on several nodes. '+
    'Free space on different stores may refer to the same physical disks.</p>';
  box.hidden=!nodes.length;
}

function visibleGuests(guests,backup){
  const {query,status,sort}=machineFilters;
  const needle=query.trim().toLowerCase();
  const filtered=guests.filter(g=>(!['running','stopped'].includes(status)||g.status===status)&&
    (status!=='favourites'||guestPreference(g).favourite)&&
    [machineName(g),g.node,g.vmid,...guestTags(g)].some(v=>String(v).toLowerCase().includes(needle))&&
    (!backup||backupMatches(backup,g)));
  const byName=(a,b)=>inventoryNames.compare(machineName(a),machineName(b))||a.vmid-b.vmid;
  const rank=g=>g.status==='running'&&Number.isFinite(g[sort])?g[sort]:-1;
  return filtered.sort((a,b)=>{
    if(sort==='vmid')return a.vmid-b.vmid;
    if(sort==='node')return a.node.localeCompare(b.node)||byName(a,b);
    if(sort==='name')return byName(a,b);
    return rank(b)-rank(a)||byName(a,b);
  });
}

function guestAllocation(guest){
  const cpu=guest.maxcpu==null?'—':esc(guest.maxcpu)+' vCPU';
  const limit=guest.maxmem?inventorySize(guest.maxmem)+' RAM':'RAM unavailable';
  if(guest.status!=='running'||guest.template)return cpu+'<small>'+limit+'</small>';
  const processor=usageFraction(guest,'cpu'),memory=usageFraction(guest,'mem');
  const bar=(metric,used)=>used==null?'':'<meter class="metric-'+metric+'" aria-hidden="true" min="0" max="100" value="'+
    Math.min(Math.round(used*100),100)+'"></meter>';
  return '<span>'+(processor==null?'':Math.round(processor*100)+'% · ')+cpu+bar('cpu',processor)+'</span><small>'+
    (Number.isFinite(guest.mem)?inventorySize(guest.mem)+' / ':'')+limit+bar('mem',memory)+'</small>';
}

function inventoryControls(guest,key){
  return powerButton(guest)+(guest.status==='running'?'<button type="button" data-restart-vm="'+key+'">Restart…</button>':'')+
    '<button type="button" data-refresh-connection="'+key+'">Refresh connection</button>'+
    '<button type="button" data-backup-vm="'+key+'">Back up…</button>'+
    '<button type="button" data-machine="'+key+'" data-section="hardware">Hardware &amp; settings</button>'+
    '<button type="button" data-machine="'+key+'" data-section="troubleshoot">Troubleshoot</button>'+
    '<button type="button" data-guest-updates="'+key+'">Guest updates</button>'+
    '<button type="button" data-machine="'+key+'" data-section="snapshots">Snapshots</button>'+
    mgButton('Advanced controls','manage-vm',guest.vmid);
}

function advancedGuestControls(id){
  return mgButton('Power / settings','manage-vm',id)+mgButton('Connection','connection',id)+
    mgButton('Snapshots','snapshots',id)+btn('Backup','backup',id)+btn('Start','start',id)+
    btn('Finish setup','finish-setup',id)+btn('Template','convert-template',id);
}

function advancedGuestTable(guests){
  const rows=guests.map(g=>inventoryRow(g,null,true)).join('')||
    '<tr><td class="inventory-empty" colspan="5">No guests found.</td></tr>';
  return '<div class="inventory panel"><table><thead><tr><th><span class="visually-hidden">Type</span></th>'+
    '<th>Machine</th><th>Status</th><th>Resources</th><th>Actions</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
}

function inventoryRow(g,backup,advanced=false){
  const key=esc(machineKey(g)),name=esc(machineName(g)),node=esc(g.node),id=esc(g.vmid);
  const container=g.type==='lxc',selectable=!g.template&&!container;
  const icon=container?'box':g.template?'layers':guestIcon(g);
  const pick=selectable&&!advanced?'<input type="checkbox" aria-label="Select '+name+' on '+node+'" data-machine-key="'+key+'" data-machine-name="'+name+'" '+
    (machineFilters.selected.has(machineKey(g))?'checked':'')+'>':'<span class="bi bi-'+icon+'" aria-hidden="true"></span>';
  const link=selectable&&!advanced?'<button class="machine-link" data-machine="'+key+'"><span class="bi bi-'+icon+'" aria-hidden="true"></span> '+name+'</button>':'<strong>'+name+'</strong>';
  const tags=guestTags(g);
  const stateLabel=g.template?'Template':g.status||'unknown';
  const uptime=g.status==='running'&&g.uptime?'<small>Up '+esc(upFor(g.uptime))+'</small>':'';
  const info=selectable&&g.last_winrm_check?'<small>WinRM login checked '+esc(new Date(g.last_winrm_check*1000).toLocaleDateString())+'</small>':'';
  const actions=container?'<small>Read only</small>':g.template?'<button data-clone-template="'+id+'">Clone template</button>':
    '<div class="row-actions"><button data-simple="apply" data-id="'+id+'" aria-label="Run script on '+name+'"><span class="bi bi-terminal" aria-hidden="true"></span> Run script</button>'+
    (!advanced&&g.status==='running'?'<button type="button" data-remote="'+key+'" aria-label="Connect to '+name+'" aria-haspopup="dialog">Connect</button>':'')+
    '<details class="machine-menu"><summary aria-label="Manage '+name+'">Manage</summary><div>'+
    (advanced?advancedGuestControls(g.vmid):inventoryControls(g,key))+'</div></details></div>';
  const named=selectable&&!advanced?'<div class="machine-name-row">'+link+guestStar(g)+'</div>':link;
  return '<tr><td class="pick">'+pick+'</td><td class="machine-name">'+named+'<small>'+node+(container?' · CT ':' · VM ')+id+
    (tags.length?' · '+esc(tags.join(' · ')):'')+'</small>'+info+(backup?backupLabel(backup,g):'')+'</td>'+
    '<td class="machine-state"><span class="pill '+esc(stateLabel)+'">'+esc(stateLabel)+'</span>'+uptime+'</td>'+
    '<td class="capacity">'+guestAllocation(g)+'</td><td class="machine-actions">'+actions+'</td></tr>';
}

function selectMachine(box,checked){
  if(checked)machineFilters.selected.set(box.dataset.machineKey,box.dataset.machineName);
  else machineFilters.selected.delete(box.dataset.machineKey);
}

function refreshSelection(){
  const checked=machineFilters.selected.size;
  const boxes=[...document.querySelectorAll('#machine-rows [data-machine-key]')];
  for(const box of boxes)box.checked=machineFilters.selected.has(box.dataset.machineKey);
  const selected=boxes.filter(b=>b.checked).length;
  const hidden=checked-selected;
  const select=$('#select-visible');
  select.disabled=!boxes.length;
  select.checked=Boolean(boxes.length)&&selected===boxes.length;
  select.indeterminate=selected>0&&selected<boxes.length;
  select.parentElement.hidden=!boxes.length;
  $('#inventory-selected').hidden=!checked;
  $('#selection-info').textContent=checked+' selected'+(hidden?' · '+hidden+' hidden by filters':'');
  $('#run-selected .run-label').textContent='Run script'+(checked?' ('+checked+')':'');
  $('#run-selected').classList.toggle('primary',checked>0);
  $('#run-selected').disabled=!mgGuests().length;
}

function updateMachineInventory(){
  const rows=$('#machine-rows');
  if(!rows)return;
  const guests=mgGuests(),available=new Map(guests.map(g=>[machineKey(g),machineName(g)]));
  let removed=0;
  for(const [key,name] of machineFilters.selected){
    if(available.get(key)!==name){
      machineFilters.selected.delete(key);
      removed++;
    }
  }
  if(removed)notice('Selection updated. '+removed+' VM'+(removed===1?' was':'s were')+' removed because the name, node or availability changed.');
  const templates=state.resources.filter(g=>g.type==='qemu'&&g.template);
  const containers=state.resources.filter(g=>g.type==='lxc');
  const sets={templates,containers};
  const status=machineFilters.status;
  const choices=sets[status]||guests;
  const editable=choices===guests;
  for(const button of document.querySelectorAll('[data-machine-status]')){
    const key=button.dataset.machineStatus;
    button.setAttribute('aria-pressed',String(key===status));
    button.querySelector('span').textContent=key==='favourites'?guests.filter(g=>guestPreference(g).favourite).length:
      sets[key]?.length??(key==='all'?guests.length:guests.filter(g=>g.status===key).length);
  }
  $('.operation-controls').hidden=!editable;
  $('#check-backups').hidden=!editable;
  $('#inventory-selection').hidden=!editable;
  const section=$('#inventory-backups');
  section.hidden=!editable||!section.childElementCount;
  const report=editable?section.report:null;
  const nodeRows=state.resources.filter(r=>r.type==='node');
  const nodes=nodeRows.length?nodeRows:state.nodes||[];
  const online=nodes.filter(n=>n.status==='online').length;
  const counts=[guests.length+' VM'+(guests.length===1?'':'s')];
  if(containers.length)counts.push(containers.length+' container'+(containers.length===1?'':'s'));
  counts.push(online+' online node'+(online===1?'':'s'));
  $('#content .title p').textContent=counts.join(' · ');
  const capacity=$('#inventory-capacity');
  if(capacity.source!==state.resources){
    renderCapacity(nodes);
    capacity.source=state.resources;
  }
  const shown=visibleGuests(choices,report);
  const empty=status==='favourites'?'No matching favourites. Use the star beside a VM name to add it.':
    status==='templates'?'No matching templates.':status==='containers'?'No matching containers.':
    guests.length?'No machines match these filters.':'No virtual machines discovered.';
  const html=shown.map(g=>inventoryRow(g,report)).join('')||
    '<tr><td colspan="5" class="inventory-empty">'+empty+' '+
    ((machineFilters.query||report?.filter&&report.filter!=='all'||['running','stopped','favourites'].includes(status))?
      '<button id="clear-inventory-filter">Clear filters</button>':status==='containers'?'':'<button data-view="create">Create machine or template</button>')+'</td></tr>';
  if(rows._lastRows!==html){
    const focused=document.activeElement;
    const key=focused.closest('tr')?.querySelector('[data-machine-key]')?.dataset.machineKey;
    const openKeys=new Set([...rows.querySelectorAll('details[open]')].map(menu=>menu.closest('tr').querySelector('input').dataset.machineKey));
    rows.innerHTML=html;
    rows._lastRows=html;
    for(const checkbox of rows.querySelectorAll('[data-machine-key]')){
      const row=checkbox.closest('tr');
      if(openKeys.has(checkbox.dataset.machineKey))row.querySelector('details').open=true;
      if(key===checkbox.dataset.machineKey){
        const replacement=[...row.querySelectorAll('input,button,summary')].find(el=>el.tagName===focused.tagName&&el.textContent===focused.textContent);
        replacement?.focus({preventScroll:true});
      }
    }
  }
  refreshSelection();
}

function renderRecentJobs(){
  const panel=$('#recent-jobs');
  if(!panel)return;
  panel.hidden=!jobs.length;
  const recent=jobs.slice(0,3).map(j=>`<li><button data-log="${esc(j.id)}"><span>${esc(jobLabel(j))}${j.target?.name?' · '+esc(j.target.name):''}</span><span class="pill ${esc(j.status)}">${esc(j.status)}</span></button></li>`).join('');
  panel.querySelector('ul').innerHTML=recent;
}

function renderMachines(){
  const filters=[['all','All VMs'],['favourites','Favourites'],['running','Running'],['stopped','Stopped'],['templates','Templates'],['containers','Containers']];
  $('#content').innerHTML=title('Inventory','','<button class="primary" data-view="create"><span class="bi bi-plus-lg" aria-hidden="true"></span> Create machine</button>')+
    `<details id="inventory-capacity" class="panel"><summary></summary>
      <div class="capacity-details"></div></details>
    <section class="inventory panel" aria-label="Machine inventory">
      <div class="inventory-filters" role="group" aria-label="Filter by status">${filters.map(([id,label])=>`<button data-machine-status="${id}">${label} <span></span></button>`).join('')}</div>
      <div class="inventory-tools">
        <label class="inventory-search"><span class="bi bi-search" aria-hidden="true"></span>
          <input id="machine-search" type="search" aria-label="Search by name, node, ID or tag" title="Search by name, node, ID or tag" placeholder="Name, ID or tag" value="${esc(machineFilters.query)}"></label>
        <label class="inventory-sort"><span>Sort by</span><select id="machine-sort" aria-label="Sort by"><option value="name">Name</option><option value="vmid">ID</option>
          <option value="node">Node</option><option value="cpu">Highest CPU</option><option value="mem">Most RAM used</option><option value="uptime">Longest uptime</option></select></label>
        <div class="operation-controls"><button type="button" id="run-selected" data-simple="apply"><span class="bi bi-terminal" aria-hidden="true"></span> <span class="run-label">Run script</span></button>
        <details class="machine-menu"><summary><span class="bi bi-power" aria-hidden="true"></span> Power</summary><div><button data-bulk-power="start">Power on</button><button data-bulk-power="shutdown">Graceful shutdown</button></div></details></div>
      </div>
      <div id="inventory-selection">
        <label class="check"><input type="checkbox" id="select-visible">Select visible</label>
        <div id="inventory-selected" hidden><span id="selection-info" role="status"></span>
          <button type="button" id="clear-selection">Clear selection</button>
          <button type="button" id="backup-selected">Back up…</button></div>
        <button type="button" id="check-backups"><span class="bi bi-archive" aria-hidden="true"></span> Check backups</button>
      </div>
      <div id="inventory-backups" hidden></div>
      <table><thead><tr><th scope="col"><span class="visually-hidden">Select</span></th><th>Machine</th><th>Status</th><th>Resources</th><th>Actions</th></tr></thead><tbody id="machine-rows"></tbody></table>
    </section>
    <section id="recent-jobs" class="recent-jobs" aria-label="Recent jobs"><div><h2>Recent jobs</h2><button data-view="jobs">View activity</button></div><ul></ul></section>`;
  updateMachineInventory();
  renderRecentJobs();
  $('#machine-search').oninput=e=>{machineFilters.query=e.target.value;updateMachineInventory()};
  const sort=$('#machine-sort');
  sort.value=machineFilters.sort;
  sort.onchange=()=>{machineFilters.sort=sort.value;updateMachineInventory()};
  $('.inventory-filters').onclick=e=>{
    const button=e.target.closest('[data-machine-status]');
    if(!button)return;
    machineFilters.status=button.dataset.machineStatus;
    updateMachineInventory();
  };
  $('#machine-rows').onchange=e=>{
    const key=e.target.dataset.machineKey;
    if(!key)return;
    selectMachine(e.target,e.target.checked);
    refreshSelection();
  };
  $('#select-visible').onchange=e=>{
    for(const box of document.querySelectorAll('#machine-rows [data-machine-key]')){
      selectMachine(box,e.target.checked);
    }
    updateMachineInventory();
  };
  $('#clear-selection').onclick=()=>{
    machineFilters.selected.clear();
    updateMachineInventory();
    $('#machine-search').focus();
  };
  $('#machine-rows').onclick=event=>{
    if(!event.target.closest('#clear-inventory-filter'))return;
    machineFilters.query=$('#machine-search').value='';
    if(['running','stopped','favourites'].includes(machineFilters.status))machineFilters.status='all';
    if($('#inventory-backups').report)$('#inventory-backups').report.filter=$('#backup-filter').value='all';
    updateMachineInventory();
    $('#machine-search').focus();
  };
  installBackupControls();
}
