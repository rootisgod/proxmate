/* Keep lab actions scoped to one recorded deployment and one frozen review. */
const labActionText={
  'shutdown-partial':'Shut down created VMs','delete-partial':'Delete selected VMs',
  'reset-lab':'Reset lab',checkpoint:'Save checkpoint','restore-checkpoint':'Restore checkpoint','delete-checkpoint':'Delete checkpoint',
  'auto-shutdown':'Schedule shutdown','expire-lab':'Schedule expiry','delete-lab':'Delete lab machines'
};
const labMaintenancePath=run=>'simple/labs/runs/'+encodeURIComponent(run.id)+'/maintenance';
const labWhen=time=>new Date(time*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});

function labTimerNotice(run){
  return (run.expires_at?'<small class="lab-due-delete">Deletes '+esc(labWhen(run.expires_at))+'</small>':'')+
    (run.shutdown_at?'<small class="lab-due-stop">Shuts down '+esc(labWhen(run.shutdown_at))+'</small>':'');
}

function drawLabTools(panel,run){
  const tools=panel.querySelector('.lab-tools'),owned=run.machines.some(r=>r.mode==='create'&&r.owned);
  const active=owned&&run.status==='succeeded'&&!run.retired_at;
  panel.querySelector('.lab-check').hidden=!!run.retired_at;
  tools.replaceChildren();
  if(!active&&(!run.pack_id||!['succeeded','failed','interrupted'].includes(run.status)))return;
  const note=run.retired_at?'Machines removed on '+labWhen(run.retired_at)+'. The definition and job logs are still available.':
    run.removed?.length?'Some machines were removed. Review the remaining machines before continuing.':
    active?'Checkpoints, timers, fresh copies and cleanup.':'Create a fresh deployment from the saved definition.';
  tools.innerHTML='<div class="lab-tools-row">'+workspaceArtwork('labs','page-symbol')+'<div><h3>Lab tools</h3><p>'+esc(note)+'</p>'+labTimerNotice(run)+'</div>'+
    '<button type="button" data-lab-tools>'+(active?'Manage lab…':'Reuse lab…')+'</button></div>';
  tools.querySelector('[data-lab-tools]').onclick=()=>labTools(run);
}

async function repeatLab(run,mode){
  const back=()=>labTools(run);
  const area=labStep(mode==='clone'?'Clone lab':'Rebuild lab','<p role="status">Reading the saved definition and checking local choices…</p>','Back to lab tools','',back);
  const path='simple/labs/runs/'+encodeURIComponent(run.id)+'/setup';
  try{
    const [pack,hints]=await Promise.all([api('simple/labs/packs/'+encodeURIComponent(run.pack_id)),api(path)]);
    if(!labActive(area))return;
    if(hints.run_id!==run.id||hints.server_id!==serverInfo.id||hints.pack_id!==pack.id||
        !pack.machines.every(m=>m.source.kind==='existing'?!Object.hasOwn(hints.bindings,m.key):Object.hasOwn(hints.bindings,m.key)))
      throw Error('The saved definition or server changed. Reopen Labs.');
    const bindings=Object.create(null);
    const created=pack.machines.filter(m=>m.source.kind!=='existing');
    const used=new Set([...state.resources,...run.machines,...jobs.filter(activeJob).map(j=>j.target)]
      .map(item=>item?.name?.toLowerCase()).filter(Boolean));
    const names=suggestedLabNames(created.map(m=>hints.bindings[m.key].name),12,used);
    created.forEach((m,i)=>{
      bindings[m.key]={...hints.bindings[m.key]};
      if(mode==='clone')bindings[m.key].name=names[i];
    });
    await prepareLabSetup(pack,area,{mode,bindings});
  }catch(error){
    if(labActive(area)){area.replaceChildren();$('#lab-error').textContent=error.message}
  }
}

function labToolRow(title,detail,button,attrs,icon=''){
  return '<div class="lab-tools-row">'+(icon?'<span class="lab-tool-icon bi bi-'+icon+'" aria-hidden="true"></span>':'')+
    '<div><h3>'+esc(title)+'</h3><p>'+esc(detail)+'</p></div><button type="button" '+attrs+'>'+esc(button)+'</button></div>';
}

async function labTools(run,notice=''){
  const back=()=>openLabRun(run.id);
  const area=labStep('Manage '+run.name,'<p role="status">Loading checkpoints and timers…</p>','Back to deployment','',back);
  const owned=run.machines.some(m=>m.mode==='create'&&m.owned);
  const canRemove=run.status==='succeeded'&&owned&&!run.retired_at;
  const active=canRemove&&!run.removed?.length;
  const cards=[];
  if(notice)cards.push('<p role="status" class="lab-reuse-note">'+esc(notice)+'</p>');
  if(active){
    cards.push(labToolRow('Checkpoints','Stop the lab, save each VM, then restart the ones that were running.','New checkpoint…','data-new-point','camera'));
    cards.push('<div class="lab-points"></div>');
    cards.push(labToolRow('Timers','Shut down after a session or set an expiry date for a disposable lab.','Set timer…','data-new-timer','clock'));
    cards.push('<div class="lab-timers"></div>');
  }
  if(run.pack_id){
    if(owned)cards.push(labToolRow('Clone lab','Build a second copy with new machine names.','Clone…','data-repeat="clone"','copy'));
    cards.push(labToolRow('Rebuild lab',owned?'Set up fresh VMs with the original names. Existing machines stay untouched.':
      'Reuse the saved definition and choose the local targets again.','Rebuild…','data-repeat="rebuild"','arrow-repeat'));
  }
  if(canRemove)cards.push('<details class="lab-cleanup"><summary>Remove lab machines</summary>'+
    labToolRow('Delete stopped machines','Keep existing script targets, credentials, backups and the lab definition.','Review deletion…','data-remove-lab','trash')+'</details>');
  area.innerHTML='<div class="lab-tools-list">'+cards.join('')+'</div>';
  for(const b of area.querySelectorAll('[data-repeat]'))b.onclick=()=>repeatLab(run,b.dataset.repeat);
  const remove=area.querySelector('[data-remove-lab]');
  if(remove)remove.onclick=()=>reviewLabMaintenance(run,{operation:'delete-lab'});
  if(!active)return;
  const points=area.querySelector('.lab-points'),timers=area.querySelector('.lab-timers');
  area.querySelector('[data-new-point]').onclick=()=>newLabCheckpoint(run);
  area.querySelector('[data-new-timer]').onclick=()=>newLabTimer(run);
  points.innerHTML='<p role="status">Checking saved checkpoints…</p>';
  try{
    const summary=await api(labMaintenancePath(run));
    if(!labActive(area))return;
    if(summary.server_id!==serverInfo.id||summary.run_id!==run.id)throw Error('Reopen the deployment on the selected server.');
    points.replaceChildren();
    for(const point of summary.checkpoints){
      const row=document.createElement('div');
      row.className='lab-saved-point';
      row.innerHTML='<div><strong>'+esc(point.snapshot)+'</strong><p>'+esc(labWhen(point.created))+
        (point.description?' · '+esc(point.description):'')+'</p></div><button type="button" data-reset-point>Reset lab…</button><button type="button" data-restore-point>Restore offline…</button>'+
        '<button type="button" data-delete-point>Delete…</button>';
      row.querySelector('[data-restore-point]').onclick=()=>reviewLabMaintenance(run,{operation:'restore-checkpoint',checkpoint_id:point.id});
      row.querySelector('[data-reset-point]').onclick=()=>reviewLabMaintenance(run,{operation:'reset-lab',checkpoint_id:point.id});
      row.querySelector('[data-delete-point]').onclick=()=>reviewLabMaintenance(run,{operation:'delete-checkpoint',checkpoint_id:point.id});
      points.append(row);
    }
    for(const timer of summary.timers.filter(t=>t.enabled)){
      timers.insertAdjacentHTML('beforeend',labToolRow(timer.label,labWhen(timer.due),'Cancel timer…','data-cancel-lab-timer'));
      timers.lastElementChild.querySelector('button').onclick=()=>cancelLabTimer(run,timer);
    }
  }catch(error){
    if(labActive(area)){points.replaceChildren();$('#lab-error').textContent=error.message}
  }
}

function cancelLabTimer(run,timer){
  const fields=labStep('Cancel timer','<p>Cancel <strong>'+esc(timer.label)+'</strong> scheduled for '+esc(labWhen(timer.due))+'?</p>'+
    '<button type="button" data-tools-back>Keep timer</button>','Cancel timer','Checking timer…',async area=>{
      await api('simple/timers/cancel',{id:timer.id,confirmed:true});
      if(labActive(area))labTools(run,'Timer cancelled.');
    });
  fields.querySelector('[data-tools-back]').onclick=()=>labTools(run);
}

function newLabCheckpoint(run){
  const suggested='lab-'+new Date().toISOString().replace(/\D/g,'').slice(0,14);
  const fields=labStep('Save a lab checkpoint',
    '<p>Give this point a name you’ll recognise, such as <strong>before-domain-join</strong>.</p>'+
    wf('snapshot','Checkpoint name',suggested,'text','required maxlength="40"')+
    '<label>Notes (optional)<textarea name="description" maxlength="1000" rows="2"></textarea></label>'+
    '<p>Running VMs will shut down briefly. Make sure the storage supports snapshots. Keep a separate backup.</p>'+
    '<button type="button" data-tools-back>Back to lab tools</button>','Review checkpoint','Checking the lab…',
    area=>reviewLabMaintenance(run,{operation:'checkpoint',snapshot:area.querySelector('[name=snapshot]').value.trim(),
      description:area.querySelector('[name=description]').value.trim()}));
  fields.querySelector('[data-tools-back]').onclick=()=>labTools(run);
  fields.querySelector('[name=snapshot]').select();
}

function newLabTimer(run){
  const fields=labStep('Set a lab timer',
    labSelect('operation','When the timer ends',[['auto-shutdown','Shut down and keep machines'],['expire-lab','Shut down and permanently delete machines']],'auto-shutdown')+
    wf('after_hours','Hours from review',4,'number','min="1" max="8760" step="1" required')+
    '<p data-due role="status"></p><p data-effect class="lab-timer-danger" hidden>Expiry deletes the reviewed VMs, attached disks and snapshots. Use it only for a disposable lab.</p>'+
    '<p>One time only. You can cancel before the job queues. Missed timers expire after 15 minutes.</p>'+
    '<button type="button" data-tools-back>Back to lab tools</button>','Review timer','Checking the lab…',
    ()=>reviewLabMaintenance(run,{operation:type.value,after_hours:Number(hours.value)}));
  const type=fields.querySelector('[name=operation]'),hours=fields.querySelector('[name=after_hours]');
  function show(){
    fields.querySelector('[data-due]').textContent=hours.checkValidity()?'Around '+labWhen(Date.now()/1000+Number(hours.value)*3600):'Choose 1 to 8,760 hours.';
    fields.querySelector('[data-effect]').hidden=type.value!=='expire-lab';
  }
  type.onchange=hours.oninput=show;
  fields.querySelector('[data-tools-back]').onclick=()=>labTools(run);
  show();
}

function labMaintenanceSummary(plan,roles){
  const action=plan.operation;
  const labels={
    'shutdown-partial':'Shut down if running','delete-partial':'Shut down and delete',keep:'Keep · no change',
    'reset-lab':'Restore and start',checkpoint:'Save checkpoint','restore-checkpoint':'Restore while off','delete-checkpoint':'Remove snapshot',
    'delete-lab':'Permanently delete','expire-lab':'Shut down and delete','auto-shutdown':'Shut down if running',
    existing:'Existing VM · untouched',removed:'Already removed'
  };
  const text={
    'shutdown-partial':'Shut down only the recorded VMs in this deployment. Existing VMs stay untouched.',
    'delete-partial':(plan.scope==='failed'?'Keep successful machines. ':'')+'Shut down and permanently delete the marked VMs, disks and snapshots. You will need a new deployment to build them again.',
    checkpoint:'Running VMs shut down in reverse dependency order. Once all are off, Proxmate snapshots each disk and configuration, then restarts the VMs that were running. Memory is excluded.',
    'restore-checkpoint':'Reverts every listed VM’s disks and configuration. Newer changes will be lost. Machines stay off. Check domain controllers, replication partners and time before bringing the lab back online.',
    'reset-lab':'Shuts down the lab in reverse order and discards changes since this checkpoint, including changes to disks and configuration. After every restore succeeds, all restored VMs start in dependency order, including VMs that were off. Verify logins and domain health afterwards. Existing VMs stay untouched.',
    'delete-checkpoint':'Removes these snapshots from storage. The VMs keep their current state and the checkpoint can no longer be restored.',
    'delete-lab':'Permanently removes the listed machines, including their disks and snapshots. The definition, shared credentials and backups stay available.',
    'expire-lab':'At expiry, Proxmate gracefully shuts down the listed VMs and permanently removes them, their disks and their snapshots. Changed machines block removal. Saved credentials and backups are retained.',
    'auto-shutdown':'At the scheduled time, Proxmate shuts down running lab VMs in the listed order. Already stopped machines stay off.'
  };
  const rows=plan.machines.map(m=>{
    const affected=m.action===action;
    const role=roles.find(r=>r.key===m.key);
    const label=m.action==='keep'&&!role.owned?
      (role.status==='blocked'?'Not started':'No creation record'):labels[m.action];
    const details=m.disks?'<small>Disks · '+esc(m.disks.join(', ')||'None')+'</small><small>Snapshots · '+esc(m.snapshots.join(', ')||'None')+'</small>':'';
    return '<li><div><strong>'+esc(m.name)+'</strong><small>'+esc(m.node)+' / VM '+esc(m.vmid)+
      (m.status?' · '+esc(m.status):'')+'</small>'+details+'</div><span class="'+(affected?'power-change':'')+'">'+esc(label)+'</span></li>';
  }).join('');
  const when=plan.due?'<p><strong>'+esc(labWhen(plan.due))+'</strong> · Local time</p>':'';
  const point=plan.snapshot?'<p>Checkpoint <strong>'+esc(plan.snapshot)+'</strong>'+(plan.description?' · '+esc(plan.description):'')+'</p>':'';
  const confirm=plan.dangerous?wc('risk_confirmed','I understand that I may permanently lose data.')+
    wf('confirmation','Type <strong>'+esc(plan.confirmation)+'</strong> to confirm','','text','autocomplete="off" required'):
    wc('confirmed','I’ve checked the machines and timing.');
  return '<div class="lab-power-review"><h3>'+esc(plan.name)+'</h3>'+point+when+'<p>'+text[action]+'</p><ol>'+rows+
    '</ol><p>Proxmate stops at the first failure. Earlier changes stay in place. It never forces a shutdown.</p>'+
    confirm+'<button type="button" data-tools-back>Back to '+(action.endsWith('-partial')?'deployment':'lab tools')+'</button></div>';
}

async function reviewLabMaintenance(run,request){
  const action=request.operation,label=labActionText[action];
  const partial=action.endsWith('-partial');
  const path=labMaintenancePath(run),back=()=>partial?openLabRun(run.id):labTools(run);
  const loading=labStep(label,'<p role="status">Checking ownership, power and storage on each machine…</p>',partial?'Back to deployment':'Back to lab tools','',back);
  let plan;
  try{
    plan=await api(path+'/plan',request);
    if(!labActive(loading))return;
    const roles=partial||['auto-shutdown','expire-lab','delete-lab'].includes(action)?[...run.machines].reverse():run.machines;
    if(!plan.id||plan.operation!==action||run.id!==plan.run_id||plan.server_id!==serverInfo.id||plan.machines.length!==roles.length||
      (partial&&(plan.scope!==request.scope||plan.dangerous!==(action==='delete-partial')))||
      !roles.every((role,i)=>{
        const m=plan.machines[i];
        const keep=partial&&(!role.owned||!['failed','interrupted','succeeded'].includes(role.status)||
          (request.scope==='failed'&&role.status==='succeeded'));
        const expected=role.mode==='existing'?'existing':run.removed?.includes(role.key)?'removed':keep?'keep':action;
        return m.action===expected&&['key','node','vmid','name'].every(k=>role[k]===m[k]);
      }))throw Error('The deployment or server changed. Reopen this lab and review again.');
  }catch(error){
    if(labActive(loading)){
      loading.replaceChildren();
      $('#lab-error').textContent=error.message;
      if(error.message.includes('Shut down the lab first')){
        loading.append(buildButton('Review lab shutdown',()=>reviewLabPower(run,'shutdown')));
      }
    }
    return;
  }
  const area=labStep('Review · '+label,labMaintenanceSummary(plan,run.machines),label,'Saving your approval…',async fields=>{
    if(plan.server_id!==serverInfo.id)throw Error('Reopen the lab on the original server.');
    const payload={plan_id:plan.id,confirmed:true};
    if(plan.dangerous){
      payload.risk_confirmed=fields.querySelector('[name=risk_confirmed]').checked;
      payload.confirmation=fields.querySelector('[name=confirmation]').value;
      if(!payload.risk_confirmed||payload.confirmation!==plan.confirmation)throw Error('Acknowledge the risk and enter the exact name shown.');
    }else if(!fields.querySelector('[name=confirmed]').checked)throw Error('Check the machines and confirm this review.');
    const result=await api(path+'/run',payload);
    if(!labActive(fields))return;
    if(result.timer){
      await labTools(run,result.timer.enabled?'Scheduled for '+labWhen(result.timer.due)+'.':result.timer.outcome);
      return;
    }
    $('#lab-dialog').close();
    navigateWorkspace('jobs');
    openJobLog(result.id,label);
    await refresh();
  });
  area.querySelector('[data-tools-back]').onclick=back;
}
