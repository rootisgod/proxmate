/* Opening the workspace reads inventory only. Checking and installing are separate reviewed jobs. */
let updateFocus=null;
function openGuestUpdates(guest){
  updateFocus={server:serverInfo.id,key:machineKey(guest),name:guest.name,identity:guest.identity};
  navigateWorkspace('updates');
}

document.addEventListener('click',event=>{
  const link=event.target.closest('[data-guest-updates]');
  if(!link)return;
  const guest=mgGuests().find(g=>machineKey(g)===link.dataset.guestUpdates);
  if(guest)openGuestUpdates(guest);
});

function reviewUpdates(rows,mode){
  const install=mode==='install',server=serverInfo.id;
  const targets=rows.map(({node,vmid,identity})=>({node,vmid,identity}));
  const count=targets.length+(targets.length===1?' VM':' VMs');
  let plan=null,revision=0;
  const dialog=$('#manage-dialog'),submit=$('#manage-submit');
  const options=install?'<div class="update-options">'+
    wc('snapshot_before','Take a snapshot before updating each VM',true)+
    '<small>Keep snapshots for manual recovery. If one fails, skip that VM. A new snapshot blocks automatic VM deletion.</small>'+
    wc('reboot','Allow restarts when required')+
    '<small>Restarts interrupt sessions. Windows may restart more than once.</small></div>':'';
  mgDialog(install?'Review guest updates':'Check for updates',
    '<p>'+(install?'Install updates on one VM at a time using its verified login. The available packages may change before the job runs.':
      'Refresh update information using each verified login. No packages will be installed and no VMs will restart.')+'</p>'+
    options+'<div id="update-review" role="status"></div>',async values=>{
      if(!plan||serverInfo.id!==server||!serverInfo.connected)throw Error('Reopen Guest updates and review the selection.');
      if(install&&(values.reboot!==plan.reboot||values.snapshot_before!==plan.snapshot_before))throw Error('Review the new settings first.');
      if(optionsHost)optionsHost.inert=true;
      try{
        await api('simple/updates/run',{plan_id:plan.id,confirmed:true,...(plan.reboot?{reboot_confirmed:true}:{})});
        if(host.isConnected)dialog.close();
      }finally{if(optionsHost)optionsHost.inert=false}
      if(view==='updates'&&serverInfo.id===server){
        const page=$('#guest-updates');
        if(page)page.selection.clear();
        await refresh();
      }
      notice('Guest update '+(install?'installation':'check')+' queued for '+count+'. Follow progress in Activity.');
    },install?'Install updates':'Check '+count);
  const host=$('#update-review');
  const optionsHost=$('#manage-fields .update-options');
  async function load(){
    const request=++revision;
    plan=null;
    setButtonBusy(submit,true);
    $('#manage-error').textContent='';
    host.textContent='Checking VM identities and saved logins…';
    try{
      const settings=mgValues();
      const result=await api('simple/updates/plan',{mode,targets,...(install?{snapshot_before:settings.snapshot_before,reboot:settings.reboot}:{})});
      if(!host.isConnected||!dialog.open||request!==revision)return;
      if(result.server_id!==server||result.mode!==mode||targets.length!==result.targets.length||
        result.reboot!==(install&&settings.reboot)||result.snapshot_before!==(install&&settings.snapshot_before)||
        targets.some((t,i)=>t.identity!==result.targets[i].identity||machineKey(t)!==machineKey(result.targets[i]))){
        throw Error('The selected machines changed. Refresh Guest updates.');
      }
      host.innerHTML='<h3>'+count+' selected</h3>'+result.targets.map(t=>
        '<div class="update-target"><strong>'+esc(t.name||'VM '+t.vmid)+'</strong> · '+esc(t.node)+' / '+esc(t.vmid)+
        '<small>'+esc(result.scope[t.platform])+' · '+esc(t.credential_name)+'</small>'+
        (t.snapshot?'<small>Snapshot · '+esc(t.snapshot)+'</small>':'')+'</div>').join('')+
        (install&&!result.snapshot_before?'<p class="update-warning">No pre-update snapshots will be taken.</p>':'');
      plan=result;
    }catch(error){
      if(host.isConnected&&request===revision)host.textContent=error.message;
    }finally{
      if(host.isConnected&&request===revision){setButtonBusy(submit,false);submit.disabled=!plan}
    }
  }
  if(optionsHost)optionsHost.onchange=load;
  load();
}

function updateStatus(row,job){
  const last=row.last;
  if(job)return '<strong class="update-working">'+(job.status==='queued'?'Queued':'In progress')+'</strong><small>'+
    (job.operation==='install-updates'?'Installing updates':'Checking for updates')+'</small>';
  if(!last)return '<strong>'+(row.ready?'Not checked':esc(row.reason))+'</strong>';
  if(last.status==='failed')return '<strong class="update-warning">'+(last.mode==='install'?'Install':'Check')+' failed</strong><small>'+esc(last.reason)+'</small>';
  const reboot=last.reboot_required===true?'Restart needed':last.reboot_required===null?'Restart status unknown':last.rebooted?'Restarted':'';
  const label=last.mode==='check'?'Checked':last.changed?'Updated':'No changes';
  return '<strong class="'+(last.available?'update-pending':'update-clear')+'">'+
    (last.available?esc(last.available)+' pending':'No pending updates')+'</strong>'+
    (reboot?'<small class="'+(last.reboot_required?'update-warning':'')+'">'+reboot+'</small>':'')+
    '<small>'+label+' · '+esc(reportTime(last.checked_at))+'</small>';
}

function updateMachineRow(row,job,selected){
  const key=esc(machineKey(row)),last=row.last,available=row.ready&&!job;
  const label=row.name||'VM '+row.vmid;
  const platform={windows:'Windows',linux:'Linux'}[row.platform];
  const log=job?.id||last?.job_id;
  const action=available?'<button data-update-one="'+key+'">'+(last?.available?'Install…':'Check…')+'</button>':
    !job?'<button data-update-open="'+key+'">'+(row.reason==='Verify guest login'?'Verify login':'Open VM')+'</button>':'';
  return '<li class="update-row'+(selected?' selected':'')+'"><label>'+
    '<input type="checkbox" data-update-key="'+key+'" '+(available?'':'disabled ')+(selected?'checked':'')+'>'+
    '<span class="update-platform bi bi-'+(row.platform==='windows'?'windows':row.platform==='linux'?'terminal':'pc-display')+'" aria-hidden="true"></span>'+
    '<span><strong>'+esc(label)+'</strong><small>'+esc(row.node)+' · VM '+esc(row.vmid)+(platform?' · '+platform:'')+'</small></span></label>'+
    '<div class="update-status">'+updateStatus(row,job)+(!available&&!job&&last?'<small>'+esc(row.reason)+'</small>':'')+'</div>'+
    '<div class="row-actions">'+(log?'<button data-log="'+esc(log)+'">View log</button>':'')+action+'</div></li>';
}

function renderGuestUpdates(){
  const server=serverInfo?.id;
  const focus=updateFocus;
  updateFocus=null;
  const previous=$('#guest-updates');
  if(previous&&previous.server===server&&!focus){previous.reload();return}
  const root=document.createElement('div');
  root.id='guest-updates';
  root.server=server;
  root.selection=new Map();
  const chosen=root.selection;
  root.innerHTML=title('Guest updates','Check Windows security and critical updates, or upgrade Linux packages with APT or DNF.')+
    '<div class="panel update-panel"><div class="update-filters">'+
    '<input type="search" placeholder="Find a VM, node or OS" aria-label="Find a VM, node or OS">'+
    '<select aria-label="Filter guest update status"><option value="">All machines</option><option value="ready">Ready to check</option>'+
    '<option value="pending">Updates pending</option><option value="reboot">Restart needed</option><option value="failed">Last run failed</option></select>'+
    '<button data-update-reload>Refresh list</button></div>'+
    '<div id="update-banner" role="status">Reading verified logins…</div>'+
    '<div class="update-controls" hidden><label class="check"><input type="checkbox" id="update-all">Select ready</label>'+
    '<span id="update-count" role="status"></span><button data-update-clear hidden>Clear</button>'+
    '<div class="row-actions"><button data-update-action="check" class="primary">Check for updates…</button>'+
    '<button data-update-action="install">Install updates…</button></div></div>'+
    '<div id="update-list"></div></div><p class="update-footnote">Results reflect the last job. Refresh list reads inventory and saved results. Only a check or install contacts the guest.</p>';
  $('#content').replaceChildren(root);
  const search=root.querySelector('input[type=search]'),filter=root.querySelector('select');
  const list=$('#update-list'),controls=root.querySelector('.update-controls');
  const banner=$('#update-banner'),all=$('#update-all'),clear=root.querySelector('[data-update-clear]');
  const reload=root.querySelector('[data-update-reload]');
  let rows=[],ready=[],limit=20,version=0,initial=focus,expanded=false;
  const current=()=>view==='updates'&&root.isConnected&&serverInfo.id===server;
  function running(row){
    return jobs.find(j=>j.action==='guest-updates'&&j.server_id===server&&activeJob(j)&&
      j.targets?.some(t=>machineKey(t)===machineKey(row)));
  }
  function select(row,on){
    if(on&&row.ready&&!running(row)){
      if(!chosen.has(machineKey(row))&&chosen.size>=limit){notice('Choose up to '+limit+' VMs at a time.');return}
      chosen.set(machineKey(row),row.identity);
    }else chosen.delete(machineKey(row));
  }
  const selected=()=>rows.filter(row=>chosen.has(machineKey(row)));
  function sync(){
    const visible=ready.filter(r=>chosen.has(machineKey(r))).length;
    all.disabled=!ready.length;
    all.checked=ready.length>0&&ready.length===visible;
    all.indeterminate=!!visible&&!all.checked;
    clear.hidden=!chosen.size;
    $('#update-count').textContent=chosen.size?chosen.size+' selected'+(visible<chosen.size?' · '+(chosen.size-visible)+' hidden':''):ready.length+' ready';
    for(const action of controls.querySelectorAll('[data-update-action]'))action.disabled=!chosen.size;
    for(const input of list.querySelectorAll('[data-update-key]')){
      input.checked=chosen.has(input.dataset.updateKey);
      input.closest('li').classList.toggle('selected',input.checked);
    }
  }
  function draw(){
    const q=search.value.trim().toLowerCase();
    const matches=rows.filter(r=>[r.name,r.node,r.vmid,r.platform].join(' ').toLowerCase().includes(q)&&
      (!filter.value||({ready:r.ready,pending:r.last?.available,reboot:r.last?.reboot_required,failed:r.last?.status==='failed'})[filter.value]));
    const open=matches.filter(r=>r.ready||running(r)),other=matches.filter(r=>!r.ready&&!running(r));
    ready=open.filter(r=>!running(r));
    const group=items=>'<ul>'+items.map(r=>updateMachineRow(r,running(r),chosen.has(machineKey(r)))).join('')+'</ul>';
    list.innerHTML=(open.length?group(open):'')+
      (other.length?'<details '+(expanded||!open.length||q||filter.value?'open':'')+'><summary>Needs setup or power · '+other.length+'</summary>'+
        '<p>Start the VM and verify a guest login on its Overview to enable updates.</p>'+group(other)+'</details>':'')+
      (!matches.length?'<p class="update-empty">'+(rows.length?'No machines match these filters.':'No virtual machines found.')+'</p>':'');
    const details=list.querySelector('details');
    if(details)details.ontoggle=()=>{if(details.isConnected)expanded=details.open};
    sync();
  }
  root.reload=async()=>{
    const ticket=++version;
    setButtonBusy(reload,true);
    try{
      const data=await api('simple/updates');
      if(!current()||ticket!==version)return;
      if(data.server_id!==server||!Array.isArray(data.machines))throw Error('Guest inventory unavailable. Refresh the list.');
      limit=data.limit;
      rows=data.machines.sort((a,b)=>inventoryNames.compare(a.name,b.name));
      for(const [key,identity] of chosen){
        const row=rows.find(r=>machineKey(r)===key);
        if(!row?.ready||row.identity!==identity||running(row))chosen.delete(key);
      }
      banner.textContent='';
      if(initial?.server===server){
        const row=rows.find(r=>machineKey(r)===initial.key);
        if(row&&(!initial.identity||row.identity===initial.identity)&&(!initial.name||row.name===initial.name)){
          search.value=String(row.vmid);
          select(row,true);
        }else banner.textContent='The selected VM changed. Choose it again from the current list.';
      }
      initial=null;
      controls.hidden=false;
      draw();
    }catch(error){
      if(current()&&ticket===version){
        banner.textContent=error.message;
        list.replaceChildren();controls.hidden=true;rows=[];chosen.clear();
      }
    }finally{if(current()&&ticket===version)setButtonBusy(reload,false)}
  };
  reload.onclick=root.reload;
  search.oninput=filter.onchange=draw;
  all.onchange=()=>{for(const row of ready)select(row,all.checked);sync()};
  clear.onclick=()=>{chosen.clear();sync()};
  list.onchange=event=>{
    const row=rows.find(r=>machineKey(r)===event.target.dataset.updateKey);
    if(row){select(row,event.target.checked);sync()}
  };
  root.onclick=event=>{
    const button=event.target.closest('button');
    if(!button)return;
    const {updateOne,updateOpen,updateAction}=button.dataset;
    if(updateAction&&chosen.size)return reviewUpdates(selected(),updateAction);
    const row=rows.find(r=>machineKey(r)===(updateOne||updateOpen));
    if(!row)return;
    if(updateOpen)return openMachine({node:row.node,vmid:row.vmid},true,
      {refreshConnection:row.reason==='Verify guest login',expectedIdentity:row.identity});
    reviewUpdates([row],row.last?.available?'install':'check');
  };
  root.reload();
}
