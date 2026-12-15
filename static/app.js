const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let state=null,jobs=[],view='machines',csrf='',action='',fixed={};
function requestId(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
async function api(path,body,extraHeaders={},responseType='json'){
  const selectedId=typeof serverInfo!=='undefined'?(serverInfo?.id??null):null;
  const headers=body?{'Content-Type':'application/json','X-CSRF-Token':csrf,'X-Proxmate-Server':selectedId||'','X-Request-ID':requestId(),...extraHeaders}:{...extraHeaders};
  let r,data;
  try{
    r=await fetch('/api/'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
    if(r.status===304&&headers['If-None-Match'])return null;
    data=r.ok&&responseType==='blob'?await r.blob():await r.json();
  }catch{
    const id=r?.headers?.get('X-Request-ID')||headers['X-Request-ID'];
    const error=Error('The dashboard could not reach the server. Check the connection and retry.'+(id?' Request '+id:''));
    error.transport=true;throw error;
  }
  if(!path.startsWith('server')&&typeof serverInfo!=='undefined'&&selectedId!==(serverInfo?.id??null))throw Error('Server changed. Reload before continuing.');
  if(!r.ok){
    if(r.status===401&&!$('#login').open)$('#login').showModal();
    const ref=r.headers?.get('X-Request-ID');
    throw Error((data.error||'Request failed')+(ref&&r.status>=500?' · Request '+ref:''));
  }
  if(responseType==='activity')data.etag=r.headers?.get('ETag');
  return data;
}
function notice(message){$('#notice').textContent=message;$('#notice').hidden=false}

function setButtonBusy(button,busy){
  button.disabled=busy;
  if(busy)button.setAttribute('aria-busy','true');
  else button.removeAttribute('aria-busy');
}

async function withBusyButton(button,work){
  if(button.disabled || button.hasAttribute('aria-busy'))return;
  setButtonBusy(button,true);
  try{return await work()}
  finally{setButtonBusy(button,false)}
}

let refreshVersion=0;
function needsInventoryDetails(){
  return ['overview','templates','backups','ansible','tasks','recipes','recovery','versions'].includes(view) ||
    Boolean(state?.details && ($('#wizard[open], #manage-dialog[open]') || ($('#editor').open&&!$('#job-log'))));
}
async function readInventory(){
  if(needsInventoryDetails())return api('state');
  const resources=await api('simple/resources');
  return {resources,nodes:resources.filter(r=>r.type==='node')};
}
function loadInventoryDetails(){
  const current=state;
  $('#content').innerHTML='<p role="status">Loading inventory details…</p>';
  if(current.loadingDetails)return;
  const revision=refreshVersion;
  current.loadingDetails=true;
  api('state').then(inventory=>{
    if(state!==current||revision!==refreshVersion)return;
    state=inventory;
    if(needsInventoryDetails())render();
  }).catch(err=>{
    if(state!==current||revision!==refreshVersion)return;
    notice(err.message);
    if(needsInventoryDetails())$('#content').innerHTML='<p>Inventory details are unavailable. Use Refresh to retry.</p>';
  }).finally(()=>{delete current.loadingDetails});
}
async function refresh(){
  const revision=++refreshVersion;
  let selected;
  try{
    selected=await api('server');if(revision!==refreshVersion)return;
    if(serverInfo&&(serverInfo.id!==selected.id||serverInfo.connected!==selected.connected)){
      resetMachineFilters();scriptSelection=null;if(view==="machine")view="machines";state=null;mg=null;lcData=null;lcLoaded=0;mgPlan=null;
      document.querySelectorAll('dialog[open]').forEach(d=>{if(d.id!=='login')d.close()});$('#content').innerHTML='';
    }
    if(!serverInfo&&!location.hash&&selected.connected&&localWorkspace.read(selected.id,'preferences').startHome===true)view='home';
    serverInfo=selected;
    // Job history lives on the dashboard and remains available if the hypervisor is offline.
    const inventory=selected.connected?readInventory().catch(error=>({error})):Promise.resolve(null);
    try{
      const feed=await readActivityFeed();
      if(revision!==refreshVersion)return;
      acceptActivityFeed(feed);
    }catch(error){
      if(revision!==refreshVersion)return;
      activityError=error.message;
      if(view!=='jobs')notice('Job history unavailable. '+error.message);
    }
    if(view==='jobs')render();
    const result=await inventory;
    if(revision!==refreshVersion)return;
    if(result?.error)throw result.error;
    state=result;$('#connection').className=state?'online':'';
    const connectionLabel=$('#connection-label');
    connectionLabel.textContent=state?(selected.url||'Connected').replace(/^https?:\/\//,''):'Disconnected';
    connectionLabel.title=state?'Connected to '+selected.url:'Disconnected';
    if(view==='machines'&&state&&typeof restoreMachineLocation==='function'&&restoreMachineLocation())return;
    if(view!=='jobs')render();
  }catch(e){
    if(revision!==refreshVersion)return;
    if(!selected)activityError=e.message;
    state=null;
    $('#connection').className='';
    $('#connection-label').textContent='Connection unavailable';
    $('#connection-label').removeAttribute('title');
    notice(e.message);
    if(!selected||view!=='jobs')render();
  }
}

function workspaceArtwork(id,className){
  return `<svg class="${esc(className)}" fill="none" aria-hidden="true" focusable="false"><use href="/static/workspace-art.svg#${esc(id)}"></use></svg>`;
}

function workspaceHeading(name,sub){
  const page=$('#workspace-nav button[aria-current=page]');
  const mark=page?.closest('.nav-section')
    ? workspaceArtwork(page.dataset.view,'page-symbol')
    : `<span class="page-symbol ${esc(page?.querySelector('.bi')?.className||'bi bi-grid')}" aria-hidden="true"></span>`;
  return `<div class="page-heading">${mark}<div><h1>${name}</h1><p>${sub}</p></div></div>`;
}
// Each wizard decides which steps are editable and supplies the corresponding buttons.
function renderWizardSteps(list, active, labels) {
  list.replaceChildren(...labels.map((label, index) => {
    const item = document.createElement('li');
    if (index === active) {
      item.setAttribute('aria-current', 'step');
      item.tabIndex = -1;
    }
    const marker = document.createElement('span');
    marker.className = 'step-number';
    marker.innerHTML = (index + 1) + '<span class="visually-hidden">.</span>';
    if (typeof label === 'string') item.append(marker, ' ' + label);
    else {
      label.prepend(marker, ' ');
      item.append(label);
    }
    return item;
  }));
}

function title(name,sub,button=''){return `<div class="title">${workspaceHeading(name,sub)}${button}</div>`}
function btn(label,a,id){return `<button data-action="${a}" ${id?`data-id="${id}"`:''}>${label}</button>`}
// Supply each narrow row with the same labels as the desktop column headings.
function recordTable(head,rows,empty){
  const body=rows.map(cells=>'<tr class="record-row">'+cells.map((html,i)=>
    '<td><span class="record-label" aria-hidden="true">'+esc(head[i])+'</span><div>'+html+'</div></td>'
  ).join('')+'</tr>');
  return table(head,body,empty);
}

function table(head,rows,empty='No recent jobs.'){
  if(!rows.length)return '<div class="panel table-empty"><span class="bi bi-inbox" aria-hidden="true"></span>'+esc(empty)+'</div>';
  const columns=head.map(name=>'<th scope="col">'+esc(name)+'</th>').join('');
  return '<div class="panel table-wrap" tabindex="0" role="region" aria-label="'+esc(head.join(', '))+'">'+
    '<table><thead><tr>'+columns+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div>';
}
function clusterOverview(guests,templates){
  const stats=[
    ['Guests',guests.length,'pc-display-horizontal','blue'],
    ['Templates',templates.length,'layers','violet'],
    ['Running',guests.filter(g=>g.status==='running').length,'play-circle','success'],
    ['Active jobs',jobs.filter(j=>['running','queued','waiting'].includes(j.status)).length,'activity','accent']
  ];
  return title('Cluster overview','Advanced provisioning and controls for your guests.',
    '<button class="primary" data-wizard="linux-cloud"><span class="bi bi-plus-lg" aria-hidden="true"></span> Build a machine</button>')+
    '<div class="stats">'+stats.map(([name,value,icon,tint])=>
      '<div class="stat"><span class="stat-icon stat-'+tint+' bi bi-'+icon+'" aria-hidden="true"></span>'+
      '<span>'+name+'</span><strong>'+value+'</strong></div>').join('')+'</div>'+
    '<div class="overview-actions"><h2>Machines</h2>'+
      '<button data-wizard="linux-cloud"><span class="bi bi-terminal" aria-hidden="true"></span> Linux wizard</button>'+
      '<button data-action="ansible"><span class="bi bi-file-code" aria-hidden="true"></span> Run a playbook</button>'+
      '<button data-action="backup"><span class="bi bi-archive" aria-hidden="true"></span> Take a backup</button></div>'+
    advancedGuestTable(guests);
}
function workspaceRoute(){
  const name=location.hash.slice(1);
  if(name==='labs/blueprints'||name==='labs/runs'||deploymentRoute())return 'labs';
  return Array.from(document.querySelectorAll('#workspace-nav [data-view]')).some(b=>b.dataset.view===name)?name:null;
}

function workspaceLocation(active=view){
  const current=active==='machine'?'machines':active;
  const links=document.querySelectorAll('#workspace-nav [data-view]');
  for(const link of links){
    const selected=link.dataset.view===current;
    link.classList.toggle('active',selected);
    if(selected){
      link.setAttribute('aria-current','page');
      const group=link.closest('[role=group]')?.getAttribute('aria-label')||'More tools';
      $('#workspace-group').textContent=group;
      $('#workspace-location').textContent=active==='machine'?'Machine details':link.textContent.trim();
      document.title=$('#workspace-location').textContent+' · Proxmate';
      const tools=link.closest('details');
      if(tools)tools.open=true;
    }else link.removeAttribute('aria-current');
  }
}

function navigateWorkspace(name){
  const previous=view;
  view=name;
  if(previous!==name||location.hash!=='#'+name)history.pushState({},'','#'+name);
  render();
  if(previous!==name){
    $('#content').focus({preventScroll:true});
    document.documentElement.scrollTop=0;
  }
}

window.addEventListener('hashchange',()=>{
  const lab=$('#lab-dialog');
  if(lab.open&&lab.dataset.route&&lab.dataset.route!==deploymentRoute())lab.close();
  if(location.hash.startsWith('#machine/')||location.hash==='#content')return;
  view=workspaceRoute()||'machines';
  render();
});

async function openMediaTool(filename,node,advanced){
  const server=serverInfo?.id;
  try{
    const inventory=await api('state');
    if(server!==serverInfo?.id||view!=='media')return;
    if(!inventory.details[node])throw Error('The selected Proxmox server is unavailable. Refresh the ISO library.');
    state=inventory;
    if(advanced)await openWizard('linux-iso',filename,'vm',node);
    else openAction('upload-iso',null,filename,node);
  }catch(error){notice(error.message)}
}
const openMediaUpload=(filename,node)=>openMediaTool(filename,node,false);
const openMediaAdvanced=(filename,node)=>openMediaTool(filename,node,true);

function render(){
  const showServer=!state&&!['scripts','tasks','credentials','jobs','dashboard-backup'].includes(view);
  workspaceLocation(showServer?'server':view);
  if(workspaceRoute()&&workspaceRoute()!==view&&view!=='machine')history.replaceState({},'','#'+view);
  if(view==='jobs'){renderActivity();return}
  if(view==='dashboard-backup'){renderDashboardBackup();return}
  if(state&&!state.details&&needsInventoryDetails()){loadInventoryDetails();return}
  if(typeof serverRender==='function'&&serverRender())return;if(view==='machine'&&typeof renderMachine==='function'){renderMachine();return}if(typeof simpleRender==='function'&&simpleRender())return;if(typeof lifecycleRender==='function'&&lifecycleRender())return;if(typeof managementRender==='function'&&managementRender())return;if(!state)return;const guests=state.resources.filter(r=>r.vmid),templates=guests.filter(r=>r.template),vms=guests.filter(r=>!r.template);let html='';
  if(view==='overview')html=clusterOverview(vms,templates);
if(view==='templates')html=title('Templates','A good starting point, every time.', '<button class="primary" data-simple="windows" data-purpose="template">＋ Template wizard</button>')+`<div class="panel"><div class="panel-head"><div><h3>Windows & Linux from ISO</h3><p>Choose Windows Server, Ubuntu, Debian or Rocky Linux. We install your software, prepare the guest and make it reusable.</p></div><button data-simple="windows" data-purpose="template">Windows template</button><button data-simple="ubuntu" data-purpose="template">Ubuntu template</button><button data-simple="debian" data-purpose="template">Debian template</button><button data-simple="rocky" data-purpose="template">Rocky template</button></div></div>`+advancedGuestTable(templates);
if(view==='backups')html=title('Backups','Snapshot-mode backups, compressed with Zstandard.','<button class="primary" data-action="backup">＋ Take backup</button>')+recordTable(['Backup archive','Node','Size'],Object.entries(state.details).flatMap(([node,d])=>(d.backups||[]).map(b=>[
      `${esc(b.volid)}`,
      `${esc(node)}`,
      `${(b.size/1073741824).toFixed(2)} GB`
    ])),'No VM backup archives found.')+'<p><button data-view="recovery">Restore, test backups and manage retention</button></p><h2>Backup activity</h2>'+activity(jobs.filter(job=>job.action==='backup'));
if(view==='ansible')html=title('Ansible','Your playbooks. Your inventory. One place to run them.','<button class="primary" data-action="ansible">＋ Run playbook</button>')+`<p>Playbooks run as the Proxmate service user inside the container. Configure SSH credentials and known_hosts for your targets. This is an administrator code-execution feature.</p>`+activity(jobs.filter(job=>job.action==='ansible'));

$('#content').innerHTML=html;document.querySelectorAll('nav button').forEach(b=>b.classList.toggle('active',b.dataset.view===view));}
function options(items,value,label){return items.map(x=>`<option value="${esc(value(x))}">${esc(label(x))}</option>`).join('')}
function select(name,label,items){return `<label>${label}<select name="${name}" required>${items}</select></label>`}
function input(name,label,value,type='text'){return `<label>${label}<input name="${name}" value="${esc(value)}" type="${type}" required></label>`}
function openAction(a,id,filename,selectedNode){if(!state)return;action=a;fixed={};const guest=state.resources.find(r=>r.vmid===Number(id));const node=selectedNode||guest?.node||state.nodes.find(n=>n.status==='online')?.node;const detail=state.details[node];if(!detail){notice('No online Proxmox server is available.');return}let f=select('node','Proxmox server',options(state.nodes.filter(n=>n.status==='online'),x=>x.node,x=>x.node));
const storage=()=>select('storage','VM storage',options(detail.storage.filter(s=>s.active&&s.content.split(',').includes('images')),s=>s.storage,s=>s.storage));
const vm=()=>select('vmid','Virtual machine',options(state.resources.filter(r=>r.type==='qemu'&&!r.template&&r.node===node),r=>r.vmid,r=>`${r.vmid} · ${r.name}`));
if(['linux-template','installer','clone'].includes(a)){f+=input('vmid','New VM ID',state.next_id,'number')+input('name','Name',a==='linux-template'?'proxmate-ubuntu-2404':'my-new-vm')+storage()+input('cores','CPU cores',2,'number')+input('memory','Memory (MB)',a==='installer'?4096:2048,'number');}
if(['linux-template','installer'].includes(a))f+=select('bridge','Network bridge',options(detail.network.filter(n=>n.type==='bridge'),x=>x.iface,x=>x.iface))+input('disk','Disk (GB)',a==='installer'?64:32,'number');
if(a==='linux-template'||a==='clone')f+=input('username','Cloud-init username','ubuntu')+'<label class="wide">SSH public key (needed for cloud-image login)<textarea name="ssh_key" placeholder="ssh-ed25519 AAAA…"></textarea></label>';
if(a==='clone')f+=select('source','Source template',options(state.resources.filter(r=>r.type==='qemu'&&r.template&&r.node===node),r=>r.vmid,r=>`${r.vmid} · ${r.name}`));
if(a==='installer')f+=select('os','Operating system','<option value="linux">Linux</option><option value="windows">Windows Server / Windows 11</option>')+select('iso','Proxmox ISO',options(detail.isos,x=>x.volid,x=>x.volid));
if(a==='ansible')f+='<label class="check wide"><input type="checkbox" name="host_confirmed">If targeting Proxmox: I reviewed this code and intend to run it on the hypervisor itself.</label>';
if(['backup','convert-template','finish-setup','start'].includes(a))f+=vm();
if(a==='backup')f+=select('backup_storage','Backup destination',options(detail.storage.filter(s=>s.active&&s.content.split(',').includes('backup')),s=>s.storage,s=>s.storage));
if(a==='finish-setup')f+='<div class="wide"><p>This detaches and deletes only the Proxmate-generated answer ISO attached to the stopped VM. Remove Windows cached answer files and rotate the setup password before sharing a template.</p><label><input type="checkbox" name="prepared" required>Installation has finished and this VM is shut down. Remove its generated answer media.</label></div>';
if(a==='convert-template')f+='<div class="wide"><p>Template conversion changes this VM into a reusable source. For Windows, run Sysprep /generalize /oobe /shutdown first. For Linux, clean machine identity and cloud-init state, then shut down.</p><label><input type="checkbox" name="prepared" required>I have generalized and shut down this guest.</label></div>';
if(a==='upload-iso'){
  fixed.filename=filename;
  f='<p class="wide">Copy <strong>'+esc(filename)+'</strong> from the Proxmate ISO folder to the storage below. The original stays in the folder.</p>'+f+
    select('storage','Destination ISO storage',options(detail.storage.filter(s=>s.active&&s.content.split(',').includes('iso')),s=>s.storage,s=>s.storage));
}
$('#action-form .modal-footer').hidden=false;
$('#action-form .modal-footer button').textContent=a==='upload-iso'?'Copy ISO':'Run operation →';
if(a==='ansible')f+=select('target','Run against','<option value="custom">Custom inventory</option><option value="proxmox">Proxmox HYPERVISOR (advanced)</option>')+'<label class="wide">Inventory<textarea name="inventory" required>[lab]\n# 192.168.1.50 ansible_user=ubuntu</textarea></label><label class="wide">Playbook<textarea name="playbook" required rows="12">---\n- name: Check connectivity\n  hosts: all\n  gather_facts: false\n  tasks:\n    - name: Ping guests\n      ansible.builtin.ping:</textarea></label>';
$('#fields').innerHTML='<div class="form-grid">'+f+'</div>';$('#form-title').textContent={'linux-template':'Create Ubuntu template',installer:'Create installer VM',clone:'Clone a template',backup:'Take a backup','convert-template':'Convert to template',ansible:'Run Ansible playbook','upload-iso':'Copy ISO to Proxmox storage',start:'Start virtual machine','finish-setup':'Remove generated answer media'}[a];$('#form-error').textContent='';$('#action-form [name=node]').value=node;if(id){const field=$(`#action-form [name=${a==='clone'?'source':'vmid'}]`);if(field)field.value=id}$('#action-form [name=node]').onchange=e=>{const chosen=e.target.value;$('#editor').close();openAction(a,null,filename,chosen)};$('#editor').showModal();}
async function readJobLog(log){
  if(log.dataset.loading)return;
  log.dataset.loading='true';
  try{
    const job=await api('jobs/'+encodeURIComponent(log.dataset.job));
    if(!log.isConnected||!$('#editor').open)return;
    const follow=log.scrollHeight-log.clientHeight-log.scrollTop<12;
    const position=log.scrollTop;
    if(log.textContent!==job.log){
      log.textContent=job.log;
      log.scrollTop=follow?log.scrollHeight:position;
    }
    if(typeof jobConnectionActions==='function')jobConnectionActions(job,log);
    if(typeof jobWindowsActions==='function')jobWindowsActions(job,log);
    jobFollowupActions(job,log);
    log.dataset.updated=String(job.updated);
    log.dataset.status=job.status;
    $('#form-title').textContent=[log.dataset.label||jobLabel(job),job.target?.name,job.status].filter(Boolean).join(' · ');
    $('#form-error').textContent='';
  }catch(err){
    if(log.isConnected&&$('#editor').open)$('#form-error').textContent=err.message;
  }finally{delete log.dataset.loading}
}
function openJobLog(id,label){
  const log=document.createElement('pre');
  log.id='job-log';log.dataset.job=id;log.textContent='Loading job log…';
  log.dataset.label=label||jobs.find(j=>j.id===id)?.display_name||'';
  log.tabIndex=0;log.setAttribute('aria-label','Job log');
  const identity=document.createElement('p');
  identity.className='job-id';identity.textContent='Job ID '+id;
  $('#form-title').textContent='Job log';$('#fields').replaceChildren(identity,log);
  $('#form-error').textContent='';$('#editor .modal-footer').hidden=true;
  $('#editor').showModal();readJobLog(log);
}
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.view)navigateWorkspace(b.dataset.view);if(b.dataset.action)openAction(b.dataset.action,b.dataset.id);if(b.dataset.upload)openAction('upload-iso',null,b.dataset.upload);if(b.dataset.log)openJobLog(b.dataset.log,b.dataset.jobLabel)});
// Only floating action lists dismiss on outside interaction. Inline details stay open.
const actionMenus = 'details:is(.machine-menu,.script-options)';
function placeActions(menu) {
  if (getComputedStyle(menu.lastElementChild).position === 'static') {
    menu.classList.remove('opens-up','opens-right');
    if (menu.contains(document.activeElement)) menu.scrollIntoView({block:'nearest'});
    return;
  }
  const trigger = menu.querySelector('summary').getBoundingClientRect();
  const panel = menu.lastElementChild.getBoundingClientRect();
  const below = window.innerHeight - trigger.bottom;
  menu.classList.toggle('opens-up', below < panel.height + 10 && trigger.top > below);
  menu.classList.toggle('opens-right', trigger.right < panel.width + 8);
}
function dismissActions(event) {
  for (const menu of document.querySelectorAll(actionMenus + '[open]')) {
    if (!menu.contains(event.target) || event.type === 'click' && event.target.closest('button')) menu.open = false;
  }
}
document.addEventListener('click', dismissActions, true);
document.addEventListener('focusin', dismissActions);
document.addEventListener('toggle', event => {
  if (event.target.open && event.target.matches(actionMenus)) placeActions(event.target);
}, true);
window.addEventListener('resize', () => document.querySelectorAll(actionMenus + '[open]').forEach(placeActions));
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  const menu = document.querySelector(actionMenus + '[open]');
  if (menu) {
    menu.open = false;
    menu.querySelector('summary').focus({preventScroll:true});
    event.preventDefault();
  }
});

const navToggle=$('#nav-toggle');
function toggleNav(open){
  navToggle.setAttribute('aria-expanded',String(open));
  document.querySelector('aside').classList.toggle('nav-open',open);
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&navToggle.getAttribute('aria-expanded')==='true'){
    toggleNav(false);navToggle.focus();
  }
});
navToggle.onclick=()=>toggleNav(navToggle.getAttribute('aria-expanded')==='false');
$('#workspace-nav').addEventListener('click',e=>{
  if(e.target.closest('[data-view]')&&navToggle.getAttribute('aria-expanded')==='true'){
    toggleNav(false);
    $('#content').focus();
  }
});
$('#editor').addEventListener('close',()=>{
  if($('#editor').open)return;
  $('#editor .modal-footer').hidden=false;
  $('#fields').replaceChildren();
});
$('#close').onclick=()=>$('#editor').close();
$('#refresh').onclick=async()=>{
  const button=$('#refresh'),page=view,server=serverInfo?.id;
  if(button.disabled)return;
  setButtonBusy(button,true);
  try{
    await refresh();
    if(view!==page||server!==serverInfo?.id)return;
    if(view==='machine'&&machinePage)await openMachine(machinePage.target);
    else if(view==='media')$('.media-refresh')?.click();
    else if(mg&&[...managementViews,'scripts'].includes(view)){await loadManagement();render()}
  }catch(error){notice(error.message)}
  finally{setButtonBusy(button,false)}
};
$('#logout').onclick=async()=>{await api('logout',{});location.reload()};
$('#login-form').onsubmit=async e=>{
  e.preventDefault();
  const form=e.currentTarget;
  await withBusyButton(form.querySelector('button'),async()=>{
    try{
      const r=await api('login',{password:new FormData(form).get('password')});
      csrf=r.csrf;$('#login').close();form.reset();$('#notice').hidden=true;await refresh();
    }catch(err){$('#login-error').textContent=err.message}
  });
};
$('#action-form').onsubmit=async e=>{
  e.preventDefault();
  if($('#job-log'))return;
  const form=e.currentTarget,button=e.submitter||form.querySelector('.modal-footer button');
  await withBusyButton(button,async()=>{
    try{
      const d={action,...fixed,...Object.fromEntries(new FormData(form))};
      if(!d.ssh_key)delete d.ssh_key;
      if(d.prepared)d.prepared=true;
      if(d.host_confirmed)d.host_confirmed=true;
      await api('jobs',d);
      $('#editor').close();view='jobs';notice('Operation queued. Follow its progress below.');await refresh();
    }catch(err){$('#form-error').textContent=err.message}
  });
};
async function startDashboard(){view=workspaceRoute()||view;try{csrf=(await api('session')).csrf;await refresh()}catch{if(!$('#login').open)$('#login').showModal()}}
if(document.readyState==='complete')startDashboard();else document.addEventListener('DOMContentLoaded',startDashboard,{once:true});
let polling=false,lastInventoryRead=Date.now();

async function pollDashboard(){
  if(polling||document.hidden||!serverInfo||$('#login').open)return;
  polling=true;
  const revision=refreshVersion;
  try{
    const selected=await api('server');
    if(revision!==refreshVersion)return;
    if(selected.id!==serverInfo?.id||selected.connected!==serverInfo?.connected){await refresh();return}
    const health=$('#lab-report.health');
    updateCountdowns();
    if(health?.nextMaintenanceEnd<=Date.now())health.refreshMaintenance();
    const labRun=$('#lab-run');
    if(labRun&&['queued','running','waiting'].includes(labRun.dataset.status))await updateLabRun(labRun);
    if(revision!==refreshVersion)return;
    const feed=await readActivityFeed(true);
    if(revision!==refreshVersion)return;
    const changed=feed&&acceptActivityFeed(feed);
    const log=$('#job-log');
    if(log){
      const current=jobs.find(j=>j.id===log.dataset.job);
      const needsUpdate=current?String(current.updated)!==log.dataset.updated:
        (!log.dataset.status||['queued','running','waiting'].includes(log.dataset.status));
      if(needsUpdate)await readJobLog(log);
      if(revision!==refreshVersion)return;
    }
    if(changed&&view==='jobs')renderActivity();
    if(!state)return;
    if(changed&&view==='jobs'){
      state={resources:state.resources,nodes:state.nodes};
      lastInventoryRead=0;
    }else if(changed){
      const inventory=await readInventory();
      if(revision!==refreshVersion)return;
      state=inventory;
      lastInventoryRead=Date.now();
    }else if(['machines','home'].includes(view)&&!$('dialog[open]')&&Date.now()-lastInventoryRead>=60000){
      lastInventoryRead=Date.now();
      const resources=await api('simple/resources');
      if(revision!==refreshVersion)return;
      state.resources=resources;
      if(view==='machines'&&!$('dialog[open]'))updateMachineInventory();
      if(view==='home'&&!$('dialog[open]'))renderHome();
    }
    if(view==='schedules'&&mg)mg.schedules=await api('manage/schedules');
    if(changed&&view==='machines'&&$('#machine-rows')){updateMachineInventory();renderRecentJobs()}
    else if(view!=='jobs'&&!$('#editor').open&&(changed||view==='schedules'))render();
  }catch(error){
    if(revision===refreshVersion&&view==='jobs')showActivityWarning(error.message);
    if(revision===refreshVersion&&['machines','home'].includes(view))notice('Refresh failed. Showing the last available inventory.');
  }finally{polling=false}
}
setInterval(pollDashboard,4000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)pollDashboard()});
