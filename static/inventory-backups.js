/* A backup scan is a point-in-time read, scoped to the current Inventory screen. */
function backupInfo(report,guest){
  const row=report.byGuest.get(machineKey(guest));
  if(!row||machineName(row)!==machineName(guest))return {status:'unknown'};
  return row;
}

function backupMatches(report,guest,filter=report.filter){
  const row=backupInfo(report,guest);
  if(filter==='old')return row.latest&&report.checked_at-row.latest.ctime>7*86400;
  return filter==='all'||filter===row.status;
}

function backupLabel(report,guest){
  const row=backupInfo(report,guest);
  if(!row.latest)return '<small class="archive-'+row.status+'">'+
    (row.status==='missing'?'No archive found':'Backup unknown')+'</small>';
  const stamp=new Date(row.latest.ctime*1000);
  const days=Math.floor((report.checked_at-row.latest.ctime)/86400);
  const when=days<0?stamp.toLocaleString():days===0?'under 24h ago':days===1?'1 day ago':days+' days ago';
  return '<small title="'+esc(stamp.toLocaleString()+(row.latest.size?' · '+inventorySize(row.latest.size):''))+'">'+
    'Backup '+esc(when)+' · '+esc(row.latest.storage)+'</small>';
}

function backupGap(node){
  if(!node||node.status==='complete')return '';
  const skipped=node.stores.filter(s=>s.status!=='checked').map(s=>s.storage+' ('+s.status+')');
  return skipped.join(', ')||(node.status==='unconfigured'?'No backup storage configured':'Could not read backup storage');
}

function displayBackupReport(panel,data,filter='all'){
  const report={...data,filter,byGuest:new Map(data.machines.map(m=>[machineKey(m),m]))};
  panel.report=report;
  const {machines,nodes}=report;
  const count=filter=>machines.filter(m=>backupMatches(report,m,filter)).length;
  const problems=nodes.filter(n=>n.status!=='complete').map(n=>n.node+' · '+backupGap(n));
  panel.innerHTML='<div class="backup-result"><div><strong>Backups found for '+count('found')+' of '+machines.length+' VMs</strong>'+
    '<small>Checked '+esc(new Date(data.checked_at*1000).toLocaleString())+' · Matched by VM ID. Verify the archive before restoring.</small></div>'+
    '<label>Backup filter<select id="backup-filter">'+[['all','All VMs'],['missing','No archive found'],['old','Older than 7 days'],
      ['unknown','Unknown'],['found','Archive found']].map(([key,label])=>'<option value="'+key+'">'+label+' ('+count(key)+')</option>').join('')+
    '</select></label><button type="button" data-hide-backups>Close</button></div>'+
    (problems.length?'<p class="backup-gaps">'+esc(problems.join(' · '))+'. Missing results are marked unknown.</p>':'');
  panel.querySelector('select').value=filter;
  panel.querySelector('select').onchange=event=>{report.filter=event.target.value;updateMachineInventory()};
}

function openBackupReport(report,filter){
  if(!report||report.server_id!==serverInfo?.id)return notice('The selected server changed. Refresh Health.');
  machineFilters.query='';
  machineFilters.status='all';
  navigateWorkspace('machines');
  const panel=$('#inventory-backups');
  if(!panel)return;
  displayBackupReport(panel,report,filter);
  $('#check-backups').textContent='Check again';
  updateMachineInventory();
  $('#backup-filter').focus();
}

async function scanBackups(button){
  const panel=$('#inventory-backups');
  panel.report=null;
  panel.innerHTML='<p role="status">Checking active backup storage on each node…</p>';
  updateMachineInventory();
  try{
    const report=await api('simple/backup-coverage',{});
    if(!panel.isConnected)return;
    if(report.server_id!==serverInfo.id)throw Error('The selected server changed. Refresh Inventory.');
    displayBackupReport(panel,report);
  }catch(error){
    if(!panel.isConnected)return;
    panel.innerHTML='<p role="alert">'+esc(error.message)+' <button type="button" data-hide-backups>Close</button></p>';
  }
  button.textContent='Check again';
  updateMachineInventory();
}

function commonBackupStores(guests){
  const nodes=[...new Set(guests.map(g=>g.node))];
  const report=$('#inventory-backups')?.report;
  const byNode=nodes.map(node=>{
    if(report){
      const found=report.nodes.find(n=>n.node===node);
      return found?.stores.filter(s=>s.status==='checked').map(s=>s.storage)||[];
    }
    return state.resources.filter(s=>s.type==='storage'&&s.node===node&&s.content?.split(',').includes('backup')
      &&['available','online','active'].includes(s.status)).map(s=>s.storage);
  });
  return byNode[0].filter(name=>byNode.every(stores=>stores.includes(name))).sort();
}

function backupDestinationSummary(settings){
  const destinations=settings.backup_destinations||[];
  return '<p>Destination on each node · <strong>'+esc(settings.backup_storage)+'</strong></p>'+
    (destinations.length?'<ul class="backup-destinations">'+destinations.map(item=>'<li>'+esc(item.node)+
      (item.shared?' · Shared storage':'')+' · '+(item.available_bytes==null?'Free space unavailable':
      esc(inventorySize(item.available_bytes))+' free')+'</li>').join('')+
      '</ul><p>Free space was checked during review. Space is not reserved.</p>':'');
}

function openInventoryBackup(guests){
  if(!guests.length||guests.length>100)return notice('Select between 1 and 100 virtual machines to back up.');
  const stores=commonBackupStores(guests);
  const targets=guests.map(({node,vmid})=>({node,vmid}));
  const intro='<p>Take a snapshot-mode VM backup on each machine’s node. The storage name must be available on every selected node.</p>';
  if(!stores.length){
    mgDialog('Back up virtual machines',intro+'<p role="alert">No common active backup storage found. Check backups or select machines from one node.</p>'+
      targetSummary(guests),async()=>$('#manage-dialog').close(),'Close');
    return;
  }
  function settings(selected){
    const choose=async values=>{
      const storage=values.backup_storage;
      if(!stores.includes(storage))throw Error('Choose backup storage.');
      const plan=await api('manage/plan',{operation:'backup',targets,backup_storage:storage});
      if(mgSave!==choose||!$('#manage-dialog').open)return;
      const reviewed=new Map(plan.targets.map(t=>[machineKey(t),machineName(t)]));
      if(plan.operation!=='backup'||plan.settings?.backup_storage!==storage||plan.targets.length!==guests.length||
        !guests.every(g=>reviewed.get(machineKey(g))===machineName(g))){
        throw Error('The machines or storage changed. Refresh Inventory and check your selection.');
      }
      const confirm=async values=>{
        if(!values.confirmed)throw Error('Confirm the backup destination and machines.');
        const job=await api('manage/run',{plan_id:plan.id,confirmed:true});
        if(mgSave!==confirm)return;
        $('#manage-dialog').close();
        machineFilters.selected.clear();
        navigateWorkspace('jobs');
        openJobLog(job.id,'Backup');
        await refresh();
      };
      mgDialog('Review VM backups',backupDestinationSummary(plan.settings)+'<h3>Selected VMs ('+plan.targets.length+')</h3>'+targetSummary(plan.targets)+
        wc('confirmed','Back up exactly these VMs to the selected storage.')+'<button type="button" data-edit-backup>Back</button>',confirm,'Queue backups');
      $('#manage-fields [data-edit-backup]').onclick=()=>settings(storage);
    };
    mgDialog('Back up virtual machines',intro+mgSelect('backup_storage','Backup storage',stores.map(s=>[s,s]),selected)+
      targetSummary(guests),choose,'Review backups');
  }
  settings(stores[0]);
}

function installBackupControls(){
  const check=$('#check-backups');
  check.onclick=()=>withBusyButton(check,()=>scanBackups(check));
  $('#inventory-backups').onclick=event=>{
    if(!event.target.closest('[data-hide-backups]'))return;
    const panel=$('#inventory-backups');
    panel.report=null;
    panel.replaceChildren();
    check.textContent='Check backups';
    updateMachineInventory();
    check.focus();
  };
  $('#backup-selected').onclick=()=>openInventoryBackup(mgGuests().filter(g=>machineFilters.selected.has(machineKey(g))));
  $('#machine-rows').addEventListener('click',event=>{
    const button=event.target.closest('[data-backup-vm]');
    if(!button)return;
    button.closest('details').open=false;
    openInventoryBackup(mgGuests().filter(g=>machineKey(g)===button.dataset.backupVm));
  });
}
