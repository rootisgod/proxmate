const vmActionLabels={
  settings:'Edit machine settings',resize:'Resize CPU and memory',restart:'Restart',network:'Edit network adapter',
  'add-disk':'Add disk','expand-disk':'Expand disk',media:'Change CD/DVD',eject:'Eject ISO','boot-order':'Change boot order',
  snapshot:'Take snapshot',restore:'Restore snapshot','delete-snapshot':'Delete snapshot','delete-vm':'Delete VM'
};

function snapshotFields(){
  return wf('snapshot','Snapshot name','','text','maxlength="40" placeholder="Automatic name"')+
    mgSelect('expires','Keep for',[[0,'Until I delete it'],[1,'1 hour'],[24,'1 day'],[168,'7 days'],[720,'30 days']])+
    mgArea('description','Notes (optional)','','maxlength="1000" placeholder="What works at this point?"');
}

function snapshotInput(values){
  return {snapshot:values.snapshot.trim()||undefined,description:values.description,expires_in_hours:Number(values.expires)};
}

function bootChoices(h,order=h.boot_order){
  const available=h.bootable.filter(slot=>!order.includes(slot));
  const entries=[...order,...available].filter(slot=>h.bootable.includes(slot));
  const list=$('#boot-choices');
  if(!entries.length){list.textContent='No bootable devices found.';return}
  const draw=(focus,delta)=>{
    list.innerHTML=entries.map((slot,i)=>{
      const drive=h.drives.find(d=>d.slot===slot), adapter=h.networks.find(n=>n.slot===slot);
      return '<div><label class="check"><input type="checkbox" value="'+esc(slot)+'" '+(order.includes(slot)?'checked':'')+'>'+
        '<span><strong>'+esc(slot)+'</strong> '+esc(drive?.volume||adapter?.bridge)+'</span></label>'+
        [-1,1].map(step=>'<button type="button" data-shift="'+step+'" data-index="'+i+'" aria-label="Move '+esc(slot)+(step<0?' up':' down')+'" '+
        (entries[i+step]?'':'disabled')+'>'+(step<0?'↑':'↓')+'</button>').join('')+'</div>';
    }).join('');
    if(focus!=null){
      const buttons=[...list.querySelectorAll('button[data-index="'+focus+'"]:not(:disabled)')];
      (buttons.find(b=>Number(b.dataset.shift)===delta)||buttons[0])?.focus();
    }
  };
  list.onclick=e=>{
    const shift=e.target.closest('[data-shift]');if(!shift)return;
    const i=Number(shift.dataset.index),delta=Number(shift.dataset.shift);
    order=readBootOrder();
    entries.splice(i+delta,0,...entries.splice(i,1));
    draw(i+delta,delta);
  };
  draw();
}

function readBootOrder(){
  return [...document.querySelectorAll('#boot-choices input:checked')].map(i=>i.value);
}

function editVm(page,action,key,prior={}){
  const d=page.data,h=d.hardware,detail=page.options?.[action]||{};
  const drive=h?.drives.find(item=>item.slot===key);
  const intro='<p>'+esc(machineName(d))+' · '+esc(d.node)+' · VM '+esc(d.vmid)+'</p>';
  let fields, payload;
  if(action==='settings'){
    fields=wf('name','VM name',prior.name??d.name,'text','required maxlength="63"')+
      wf('tags','Tags, separated by commas',prior.tags??h.tags.join(', '))+
      mgArea('description','Notes',prior.description??h.description,'rows="4" maxlength="8192"')+
      wc('onboot','Start automatically with the host',prior.onboot??h.onboot)+
      '<p class="wide">Changing this label leaves the computer name inside the guest unchanged.</p>';
    payload=v=>{
      const settings={};
      for(const [name,value] of Object.entries({name:v.name.trim(),tags:v.tags.split(/[,;\s]+/).filter(Boolean),description:v.description,onboot:v.onboot})){
        if(JSON.stringify(value)!==JSON.stringify(name==='name'?d.name:h[name]))settings[name]=value;
      }
      return {settings};
    };
  }else if(action==='resize'){
    fields=wf('cores','Virtual CPUs',prior.cores??d.cores,'number','min="1" max="128" required')+
      wf('memory','Memory (MiB)',prior.memory??d.memory/1048576,'number','min="512" max="1048576" required')+
      '<p class="wide">Uses one socket. The new allocation applies on the next start.</p>';
    payload=v=>({cores:Number(v.cores),memory:Number(v.memory)});
  }else if(action==='boot-order'){
    fields='<div class="wide"><p>Enable boot devices and move the first choice to the top.</p><div id="boot-choices"></div></div>';
    payload=()=>({settings:{order:readBootOrder()}});
  }else if(action==='network'){
    const nic=h.networks.find(n=>n.slot===key);
    const bridges=new Set((detail.network||[]).filter(n=>['bridge','OVSBridge'].includes(n.type)&&n.active!==0).map(n=>n.iface));
    if(nic.bridge)bridges.add(nic.bridge);
    fields='<p class="wide">'+esc(key)+' · '+esc(nic.mac)+'</p>'+
      mgSelect('bridge','Bridge',[...bridges].map(b=>[b,b]),prior.bridge??nic.bridge)+
      wf('vlan','VLAN tag',prior.vlan??nic.vlan,'number','min="1" max="4094" placeholder="Untagged"')+
      wc('connected','Network cable connected',prior.connected??nic.connected);
    payload=v=>({settings:{slot:key,bridge:v.bridge,vlan:v.vlan?Number(v.vlan):null,connected:v.connected}});
  }else if(action==='add-disk'){
    const stores=(detail.storage||[]).filter(s=>s.active&&s.content?.split(',').includes('images'));
    fields=mgSelect('storage','Storage',stores.map(s=>[s.storage,s.storage+(Number.isFinite(s.avail)?' · '+inventorySize(s.avail)+' free':'')]),prior.storage)+
      wf('size_gib','New disk size (GiB)',prior.size_gib||32,'number','required min="1" max="65536"')+
      mgSelect('slot','Device',h.disk_slots.map(s=>[s,s]),prior.slot||h.disk_slots[0])+
      '<p class="wide">Choose a controller supported by the guest. The disk will be blank.</p>';
    payload=v=>({settings:{slot:v.slot,storage:v.storage,size_gib:Number(v.size_gib)}});
  }else if(action==='expand-disk'){
    const min=Math.floor(drive.size/1073741824)+1;
    fields='<p class="wide">'+esc(key)+' · '+esc(drive.volume)+' · '+inventorySize(drive.size)+'</p>'+
      wf('size_gib','New total size (GiB)',prior.size_gib??'','number','required min="'+min+'" max="65536" placeholder="At least '+min+'"')+
      '<p class="wide">Enter the final capacity. You will also need to extend the partition and filesystem in the guest.</p>';
    payload=v=>({settings:{slot:key,size_gib:Number(v.size_gib)}});
  }else if(action==='media'){
    const isos=(detail.isos||[]).filter(i=>i.volid!==drive?.volume);
    if(!isos.length){
      mgDialog('Choose ISO','<p>No other installer is available on '+esc(d.node)+'. Add one to ISO library first.</p>',
        ()=>{$('#manage-dialog').close();navigateWorkspace('media')},'Open ISO library');
      return;
    }
    fields='<div class="wide">'+(drive?'<p>Current drive · '+esc(key)+' · '+esc(drive.volume)+'</p>':
      mgSelect('slot','New CD/DVD drive',h.optical_slots.map(s=>[s,s]),prior.slot||key))+
      mgSelect('iso','ISO on '+esc(d.node),isos.map(i=>[i.volid,i.volid]),prior.iso)+'</div>';
    payload=v=>({settings:{slot:drive?key:v.slot,iso:v.iso}});
  }else if(action==='snapshot'){
    fields=snapshotFields();
    payload=snapshotInput;
  }else{
    const args=action==='eject'?{settings:{slot:key,iso:null}}:key?{snapshot:key}:{};
    const loading=()=>{};
    mgDialog(vmActionLabels[action],intro+'<p role="status">Checking this VM…</p>',loading,'Review');
    setButtonBusy($('#manage-submit'),true);
    return reviewVm(page,action,args,null,loading).catch(error=>{
      if(mgSave===loading)mgDialog(vmActionLabels[action],'<p role="alert">'+esc(error.message)+'</p>',()=>$('#manage-dialog').close(),'Close');
    });
  }
  const submit=async values=>{
    const args=payload(values);
    return reviewVm(page,action,args,()=>editVm(page,action,key,{...values,order:args.settings?.order}),submit);
  };
  mgDialog(vmActionLabels[action],intro+'<div class="form-grid">'+fields+'</div>',submit,'Review change');
  if(action==='boot-order')bootChoices(h,prior.order);
  if(action==='snapshot')for(const [k,v] of Object.entries(prior))if($('#manage-form').elements[k])$('#manage-form').elements[k].value=v;
}

function vmReviewContent(plan){
  const values=plan.settings||{};
  const changes=(plan.changes||[]).map(row=>'<div><strong>'+esc(row.label)+'</strong><span>'+esc(row.before)+
    '</span><span aria-hidden="true">→</span><b>'+esc(row.after)+'</b></div>').join('');
  return targetSummary(plan.targets)+(changes?'<div class="vm-changes">'+changes+'</div>':'')+
    (values.snapshot?'<p>Snapshot <strong>'+esc(values.snapshot)+'</strong></p>':'')+
    (values.description&&plan.operation==='snapshot'?'<p>'+esc(values.description)+'</p>':'')+
    (plan.operation==='resize'?'<p>'+esc(values.cores)+' vCPU · '+esc(values.memory)+' MiB · 1 socket</p>':'')+
    (plan.operation==='resize'?'<p>Applies at next start.</p>':plan.notes.map(note=>'<p>'+esc(note)+'</p>').join(''))+
    (plan.dangerous?wc('risk_confirmed','I understand the effect of this change on the selected VM.'):'')+
    (plan.confirmation?wf('confirmation','Type <strong>'+esc(plan.confirmation)+'</strong> to confirm','','text','required autocomplete="off"'):'');
}

async function reviewVm(page,action,args,back,owner){
  if(!currentMachine(page))throw Error('Reopen this VM to review the change.');
  const operation=action==='eject'?'media':action;
  const d=page.data;
  const plan=await api('manage/plan',{operation,targets:[page.target],identity:d.identity,revision:d.hardware?.revision,...args});
  if(!currentMachine(page)||owner!==mgSave||!$('#manage-dialog').open)return;
  if(plan.operation!==operation||plan.targets?.length!==1||machineKey(plan.targets[0])!==machineKey(d)||
      (d.name&&plan.targets[0].name!==d.name))throw Error('The VM changed. Refresh and review again.');
  const label=vmActionLabels[action];
  const confirm=async values=>{
    if(!currentMachine(page))throw Error('The selected VM changed. Review again.');
    if(plan.dangerous&&!values.risk_confirmed)throw Error('Confirm the effect of this operation first.');
    if(plan.confirmation&&values.confirmation!==plan.confirmation)throw Error('Type the confirmation exactly as shown.');
    const job=await api('manage/run',{plan_id:plan.id,confirmed:true,risk_confirmed:!!values.risk_confirmed,confirmation:values.confirmation});
    if(!currentMachine(page)||mgSave!==confirm)return;
    $('#manage-dialog').close();
    openJobLog(job.id,label);
    const log=$('#job-log');
    const refreshAfter=async()=>{
      if(!currentMachine(page))return;
      if(action==='delete-vm'&&log.dataset.status==='succeeded'){navigateWorkspace('machines');await refresh();return}
      await openMachine(page.target,false,{section:page.section});
    };
    $('#editor').addEventListener('close',refreshAfter,{once:true});
  };
  const submitLabel={network:'Apply network change',settings:'Save settings',media:'Mount ISO','boot-order':'Save boot order'}[action]||label;
  mgDialog('Review change',vmReviewContent(plan),confirm,submitLabel,back);
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-vm-action]');
  const page=machinePage;
  if(!button||!page||!currentMachine(page))return;
  const action=button.dataset.vmAction,key=button.dataset.key;
  try{
    if(action==='backup')return openInventoryBackup([page.data]);
    if(action==='similar')return await withBusyButton(button,()=>similarMachine(page,button));
    if(action==='checkpoint-lab'){
      const run=await withBusyButton(button,()=>api('simple/labs/runs/'+encodeURIComponent(key)));
      if(!run||!currentMachine(page)||!button.isConnected)return;
      if(run.server_id!==page.server||run.id!==key)throw Error('Reopen the lab on the selected server.');
      return labTools(run);
    }
    if(['restore-backup','add-disk','network','media'].includes(action)){
      const options=await withBusyButton(button,()=>api('simple/machine/options',{...page.target,identity:page.data.identity,for:action}));
      if(!options||!currentMachine(page)||!button.isConnected||$('#manage-dialog').open)return;
      if(options.storage&&!options.storage.length)throw Error('No active disk storage is available on this node.');
      if(action==='restore-backup')return lcRestore({...page.archives[Number(key)],node:page.data.node},null,false,options);
      page.options??={};
      page.options[action]=options;
    }
    if(action==='refresh')return openMachine(page.target);
    if(action==='copy-address'){
      try{await navigator.clipboard.writeText(key);notice('Copied '+key)}
      catch{mgDialog('Copy IP',wf('address','IP address',key,'text','readonly'),()=>$('#manage-dialog').close(),'Done');$('#manage-form').elements.address.select()}
      return;
    }
    if(action==='keep'){
      mgDialog('Keep snapshot','<p>Cancel automatic removal of this snapshot? You can still remove it manually.</p>',async()=>{
        if(!currentMachine(page))throw Error('Reopen this VM.');
        await api('simple/timers/cancel',{id:key,confirmed:true});
        $('#manage-dialog').close();
        if(currentMachine(page)&&page.section==='snapshots')drawMachineSnapshots(page);
      },'Keep snapshot');
      return;
    }
    await editVm(page,action,key);
  }catch(error){notice(error.message)}
});
