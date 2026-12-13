// Each machine section is linkable. Slow results belong to the original tab only.
const machineTabs=[
  ['overview','Overview','grid'],['performance','Performance','activity'],['hardware','Hardware','cpu'],
  ['network','Network','diagram-2'],['snapshots','Snapshots','clock-history'],['backups','Backups','archive'],
  ['troubleshoot','Troubleshoot','tools']
];

function machineRoute(page){
  return '#machine/'+[page.server,page.target.node,page.target.vmid].map(encodeURIComponent).join('/')+
    (page.section==='overview'?'':'/'+page.section);
}

function vmButton(label,action,key='',extra=''){
  return '<button type="button" data-vm-action="'+esc(action)+'" data-key="'+esc(key)+'" '+extra+'>'+esc(label)+'</button>';
}

function machineSummary(page,os){
  const d=page.data, h=d.hardware||{}, active=d.status==='running';
  const fact=(title,value,detail)=>'<div>'+title+'<strong>'+value+'</strong><small>'+esc(detail)+'</small></div>';
  const agent={responding:'Guest agent online',unavailable:h.agent_enabled?'Guest agent unavailable':'Guest agent disabled',stopped:'Guest agent idle'};
  return '<section class="panel machine-facts" aria-label="Machine details">'+
    fact('Status','<span class="pill '+esc(d.status)+'">'+esc(d.status)+'</span>',d.uptime?'Up '+upFor(d.uptime):h.onboot?'Starts with host':'Manual startup')+
    fact('Operating system',esc(os),agent[d.agent_status]||'')+
    fact('Processors',esc(d.cores??'—')+' vCPU',active&&Number.isFinite(d.cpu)?Math.round(d.cpu*100)+'% in use':h.cpu)+
    fact('Memory',inventorySize(d.memory),active&&Number.isFinite(d.memory_used)?inventorySize(d.memory_used)+' in use':'Allocated')+
    '</section><nav class="vm-tabs" aria-label="Machine sections">'+machineTabs.map(([section,label,icon])=>
      '<a href="'+esc(machineRoute({...page,section}))+'" data-vm-section="'+section+'"><i class="bi bi-'+icon+'" aria-hidden="true"></i>'+label+'</a>').join('')+'</nav>';
}

function selectMachineTab(page,section,push){
  page.section=section;
  if(push)history.pushState({},'',machineRoute(page));
  if(!page.data||!$('#vm-section'))return;
  const host=$('#vm-section');
  const overview=section==='overview';
  $('#vm-overview').hidden=!overview;
  host.hidden=overview;
  host.replaceChildren();
  for(const a of document.querySelectorAll('[data-vm-section]')){
    if(a.dataset.vmSection===section)a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  if(section==='troubleshoot')return troubleshootMachine(page);
  discoverMachineRemote(page);
  if(overview)return;
  if(section==='backups')return drawMachineBackups(page);
  if(section==='snapshots')return drawMachineSnapshots(page);
  if(section==='performance')return drawPerformance(page);
  if(!page.data.hardware){host.textContent='Refresh the machine to read its hardware.';return}
  host.innerHTML=section==='hardware'?hardwarePanel(page.data):networkPanel(page.data);
}

document.addEventListener('click',event=>{
  const tab=event.target.closest('[data-vm-section]');
  if(!tab||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();
  if(machinePage&&currentMachine(machinePage))selectMachineTab(machinePage,tab.dataset.vmSection,true);
});

function vmPanel(heading,icon,actions,body,style=''){
  return '<section class="panel machine-card vm-panel '+style+'"><header><h2><i class="bi bi-'+icon+'" aria-hidden="true"></i>'+esc(heading)+
    '</h2><div class="row-actions">'+actions+'</div></header>'+body+'</section>';
}

function vmRow(title,info,action='',note=''){
  return '<div class="vm-row"><div><strong>'+esc(title)+'</strong><span>'+esc(info)+'</span>'+
    (note?'<small>'+esc(note)+'</small>':'')+'</div><div class="row-actions">'+action+'</div></div>';
}

function hardwarePanel(d){
  const h=d.hardware, stopped=d.status==='stopped';
  const diskRows=h.drives.map(drive=>{
    const type={disk:'Disk',cdrom:'CD/DVD',system:'System disk',unused:'Unused disk','cloud-init':'Cloud-init'}[drive.kind];
    const size=drive.size?' · '+inventorySize(drive.size):'';
    let actions='';
    if(!drive.managed&&drive.kind==='cdrom'){
      actions=vmButton('Choose ISO','media',drive.slot);
      if(drive.volume!=='none')actions+=vmButton('Eject','eject',drive.slot);
    }
    if(drive.kind==='disk'&&drive.size&&!drive.volume.startsWith('/'))actions=vmButton('Expand','expand-disk',drive.slot);
    return vmRow(type+' · '+drive.slot+size,drive.volume==='none'?'Empty':drive.volume,actions,
      drive.managed?'Managed by provisioning':drive.kind==='unused'?'Detached, still on storage':!drive.backup?'Excluded from backups':'');
  }).join('');
  const add=vmButton('Add disk','add-disk','',stopped?'':'disabled title="Shut down the VM before adding a disk"')+
    (h.optical_slots.length?vmButton('Add CD/DVD','media',h.optical_slots[0]):'');
  const boot=h.boot_order.filter(Boolean).map((slot,i)=>'<span><b>'+(i+1)+'</b>'+esc(slot)+'</span>').join('');
  const tags=h.tags.map(t=>'<span>'+esc(t)+'</span>').join('');
  return (h.locked?'<p role="status">This VM is locked. Wait for its current operation to finish before making changes.</p>':'')+
    '<div class="vm-grid">'+vmPanel('Machine settings','sliders',vmButton('Edit','settings')+(d.identity?vmButton('Create similar','similar'):''),
      '<div class="vm-tags">'+(tags||'<small>No tags</small>')+'</div><p class="vm-description">'+esc(h.description||'No notes yet.')+'</p>'+
      '<small>'+(h.onboot?'Starts automatically with the host':'Manual startup')+(h.protected?' · Protected':'')+'</small>')+
    vmPanel('Compute & boot','cpu','',
      vmRow((d.cores??'—')+' vCPU · '+inventorySize(d.memory),stopped?'Changes apply at next start':'Shut down to adjust CPU or memory',
        vmButton('Resize','resize','',stopped?'':'disabled'))+
      '<div class="vm-row"><div><strong>'+esc(h.bios==='ovmf'?'UEFI':'BIOS')+' boot order</strong><div class="vm-tags">'+
      (boot||'<small>Proxmox default</small>')+'</div></div>'+vmButton('Edit order','boot-order')+'</div>')+'</div>'+
    vmPanel('Disks & installation media','device-hdd',add,diskRows||'<p>No drives configured.</p>')+
    '<details class="panel vm-danger"><summary>Remove this VM</summary><p>'+
    (h.protected?'Protection is enabled in Proxmox.':!stopped?'Shut down the machine before removing it.':
    'This permanently removes the VM, its disks and snapshots. Check your backups first.')+'</p>'+
    (h.protected||!stopped?'':vmButton('Review deletion','delete-vm','','class="danger"'))+'</details>';
}

function networkPanel(d){
  const cards=d.hardware.networks.map(n=>vmPanel(n.slot+' · '+n.model,'ethernet',n.trunks||!n.mac?'':vmButton('Edit adapter','network',n.slot),
    '<div class="vm-network-link"><strong>'+esc(n.bridge||'No bridge')+'</strong><span class="'+(n.connected?'':'offline')+'">'+
    (n.connected?'Connected':'Disconnected')+'</span></div>'+vmRow(n.mac||'No MAC reported',[
      n.trunks?'Trunks '+n.trunks:n.vlan?'VLAN '+n.vlan:'Untagged',n.firewall?'Firewall on':'Firewall off'].join(' · ')))).join('');
  return '<div class="vm-grid">'+cards+'</div>'+
    vmPanel('Guest addresses','globe2',vmButton('Refresh','refresh'),
      d.addresses.map(a=>vmRow(a.host,a.interface||'Guest agent',vmButton('Copy IP','copy-address',a.host))).join('')||
        '<p>No IP addresses reported. The VM console works without a network connection.</p>')+
    '<p class="subtle">Adapter changes affect the virtual link. Configure IP addresses and DNS inside the guest or with a script.</p>';
}

function drawMachineBackups(page){
  const archives=page.archives||[];
  const rows=archives.map((a,i)=>vmRow(new Date(a.ctime*1000).toLocaleString()+' · '+inventorySize(a.size),
    a.volid,vmButton('Restore copy','restore-backup',i),Number(a.protected)?'Protected':'')).join('');
  $('#vm-section').innerHTML=vmPanel('Backups for VM '+page.data.vmid,'archive',vmButton('Back up now','backup'),
    (rows&&page.backupGap?'<p class="backup-gaps">Partial results · '+esc(page.backupGap)+'</p>':'')+
    (rows||'<p role="status">'+esc(page.backup||'Checking backup storage…')+'</p>'))+
    '<p class="subtle">Archives match this VM ID. If the ID was reused, verify the archive before restoring. A restore creates a separate machine.</p>';
}

async function drawMachineSnapshots(page){
  const d=page.data;
  $('#vm-section').innerHTML=vmPanel('Snapshot timeline','clock-history',vmButton('Take snapshot','snapshot','','class="primary"'),
    '<div id="vm-timeline" role="status">Reading snapshots…</div>')+
    '<p class="subtle">A snapshot is a local recovery point. Keep a backup on separate storage for disaster recovery.</p>';
  const host=$('#vm-timeline');
  try{
    const list=await api('manage/snapshots/'+encodeURIComponent(d.node)+'/'+d.vmid);
    if(!host.isConnected||!currentMachine(page))return;
    const current=list.find(s=>s.name==='current')?.parent;
    const snapshots=list.filter(s=>s.name!=='current').sort((a,b)=>b.snaptime-a.snaptime);
    host.innerHTML=snapshots.length?'<ol class="vm-timeline">'+snapshots.map(s=>{
      const expiry=s.expires_at?' · Expires '+new Date(s.expires_at*1000).toLocaleString():'';
      const restore=vmButton('Restore','restore',s.name,d.status==='stopped'?'':'disabled title="Shut down the VM before restoring"');
      const together=s.checkpoint?vmButton('Manage lab…','checkpoint-lab',s.checkpoint.run_id):'';
      const note=[s.checkpoint?'Lab checkpoint · '+s.checkpoint.name:'',s.description].filter(Boolean).join(' · ');
      const controls=together+(s.timer_id?vmButton('Keep snapshot','keep',s.timer_id):'')+restore+vmButton('Delete','delete-snapshot',s.name);
      return '<li>'+vmRow(s.name+(s.name===current?' · Current base':''),new Date(s.snaptime*1000).toLocaleString()+expiry+
        (s.parent?' · From '+s.parent:'')+(s.vmstate?' · Includes RAM':''),controls,note)+'</li>';
    }).join('')+'</ol>'+(d.status==='running'?'<p>Shut down this VM to restore a snapshot.</p>':''):
      '<div class="vm-empty">'+workspaceArtwork('jobs','page-symbol')+'<div><strong>No snapshots yet</strong><p>Take one before a change so you can return to this point.</p></div></div>';
  }catch(error){if(host.isConnected)host.textContent=error.message}
}
