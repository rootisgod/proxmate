/* Recovery keeps completed machines and the original logs. Changes still require a fresh review. */
function drawLabRecovery(panel,run){
  const area=panel.querySelector('.lab-recovery');
  area.replaceChildren();
  if(!run.workspace||run.retired_at||!run.can_continue&&!['failed','interrupted'].includes(run.status))return;
  const failed=run.machines.filter(m=>['failed','interrupted'].includes(m.status)&&!run.removed?.includes(m.key));
  const owned=run.machines.filter(m=>m.mode==='create'&&m.owned&&!run.removed?.includes(m.key));
  const blocked=run.machines.filter(r=>r.status==='blocked');
  const retry=failed.map(role=>{
    if(role.retry)return labToolRow(role.name,'Next · '+role.retry.next_task+' · '+role.retry.remaining+' left'+
      (role.retry.started?' · Check for partial changes first.':''),'Retry failed steps…','data-retry="'+esc(role.key)+'"','arrow-repeat');
    if(role.retry_setup&&!run.removed?.length)return labToolRow(role.name,'Verify sign-in and finish setup on the original VM.',
      'Retry guest setup…','data-setup="'+esc(role.key)+'"','arrow-repeat');
    return labToolRow(role.name,role.mode==='existing'?'Inspect the original guest and job before retrying.':
      role.owned?'Automatic retry unavailable. Check the log and VM before starting again.':
      'No creation record. Check Inventory before starting again.','View failure','data-log="'+esc(role.last_attempt||role.job_id)+'"','exclamation-circle');
  });
  if(run.can_continue)retry.push(labToolRow(blocked.length?'Ready to continue':'Finish the lab',
    blocked.length?'Not started · '+blocked.map(m=>m.name).join(', '):'All machines finished. The checks have not run.',
    blocked.length?'Continue remaining machines…':'Finish checks…','data-continue','play-circle'));
  if(!retry.length&&!owned.length)return;
  const successes=owned.filter(m=>m.status==='succeeded').length;
  const keep=successes&&owned.some(m=>failed.includes(m));
  const partial=run.removed?.length;
  const heading=partial?'Remaining machines':run.can_continue?'Pick up where you left off':'Deployment paused';
  const guidance=partial?'A machine was removed. Use a new deployment to rebuild this lab.':
    'Completed machines stay in place. '+(blocked.length&&!run.can_continue?'Resolve the failed steps before continuing.':'');
  area.innerHTML='<h3>'+heading+'</h3><p>'+guidance+'</p>'+
    retry.join('')+(owned.length?'<details class="lab-cleanup"><summary>Stop or clean up this deployment</summary>'+
      '<p>Existing VMs and machines without a creation record stay untouched. Deleting a machine ends recovery for this deployment.</p>'+
      '<div class="lab-launchers"><button type="button" data-partial="shutdown">Shut down created VMs…</button>'+
      (keep?'<button type="button" data-partial="failed">Delete failed VMs only…</button>':'')+
      '<button type="button" data-partial="all">Delete all created VMs…</button></div></details>':'');
  area.onclick=event=>{
    const button=event.target.closest('button');
    if(!button||panel._run!==run||run.server_id!==serverInfo.id)return;
    const {retry,setup,partial}=button.dataset;
    if(retry){
      const target=failed.find(m=>m.key===retry).retry;
      reviewRemaining({id:target.job_id},target,()=>updateLabRun(panel,true));
    }else if(setup||button.hasAttribute('data-continue'))reviewLabContinuation(run,setup);
    else if(partial)reviewLabMaintenance(run,partial==='shutdown'?{operation:'shutdown-partial'}:{operation:'delete-partial',scope:partial});
  };
}

function continuationSummary(plan,run){
  const names=new Map(run.machines.map(m=>[m.key,m.name]));
  const name=key=>names.get(key)||key;
  const rows=plan.machines.map(m=>{
    const action=m.setup?'Finish setup on original VM':m.mode==='existing'?'Run scripts on existing VM':'Build new VM';
    const settings=m.setup?'Keep the existing disks and use the original login.' :
      m.mode==='existing'?'Login · '+(m.credential_name||'Originally verified login'):
      [m.source,m.edition,m.cores+' cores',m.memory+' MiB',m.disk+' GiB',m.storage,m.bridge].filter(Boolean).join(' · ');
    const extras=[m.address,m.dns_from?'DNS via '+name(m.dns_from):'',m.rdp?'Remote Desktop':'',
      m.snapshot_before?'Take a snapshot before scripts':'',m.purpose==='template'?'Finish as a template':'',
      m.disks?'Data disks · '+m.disks:''].filter(Boolean);
    const tasks=m.tasks.map(t=>{
      const values=Object.entries(t.params||{}).map(([k,v])=>k.replaceAll('_',' ')+' · '+taskValueText(v));
      return '<li>'+esc(t.name)+(values.length?'<small> · '+esc(values.join(', '))+'</small>':'')+'</li>';
    });
    return '<fieldset><legend>'+action+' · '+esc(m.name)+'</legend><p>'+esc(m.node)+' / VM '+esc(m.vmid)+
      (m.after.length?' · After '+esc(m.after.map(name).join(', ')):'')+'</p><p>'+esc(settings)+'</p>'+
      (extras.length?'<p>'+esc(extras.join(' · '))+'</p>':'')+
      (tasks.length?'<ol>'+tasks.join('')+'</ol>':'')+'</fieldset>';
  }).join('');
  return '<div class="lab-continue"><p>Use the originally approved settings and logins. Completed builds and scripts will be skipped.</p>'+rows+
    (plan.checks?'<p>Run the original lab checks when all machines are ready.</p>':'')+
    wc('confirmed','I’ve checked the machines and remaining work.')+
    wc('risk_confirmed','I approve the listed steps and their effects.')+
    (plan.existing?wc('existing_confirmed','Run the listed scripts on the existing machines.'):'')+
    (plan.baseline?wc('baseline_confirmed','After successful checks, stop the lab, save the clean reset point and restart it.'):'')+
    '<button type="button" data-continue-back>Back to deployment</button></div>';
}

async function reviewLabContinuation(run,setup){
  const back=()=>openLabRun(run.id);
  const title=setup?'Review guest setup':'Review remaining work';
  const path='simple/labs/runs/'+encodeURIComponent(run.id)+'/continue/';
  const loading=labStep(title,'<p role="status">Checking the original jobs, machines and logins…</p>','Back to deployment','',back);
  try{
    const plan=await api(path+'plan',setup?{setup}:{});
    if(!labActive(loading))return;
    const roles=run.machines.filter(m=>setup?m.key===setup&&m.retry_setup:m.status==='blocked');
    if(!plan.id||plan.run_id!==run.id||plan.server_id!==serverInfo.id||run.server_id!==serverInfo.id||
      plan.existing!==roles.some(r=>r.mode==='existing')||plan.baseline!==(!setup&&!!run.baseline)||
      roles.length!==plan.machines.length||(!roles.length&&!plan.checks)||roles.some((r,i)=>{
        const m=plan.machines[i];
        return !!m.setup!==!!setup||['key','name','node','vmid','mode','job_id','address','dns_from','rdp'].some(k=>m[k]!==r[k]);
      }))throw Error('This deployment changed. Reopen it before continuing.');
    const area=labStep(title,continuationSummary(plan,run),setup?'Retry guest setup':roles.length?'Continue deployment':'Finish checks',
      'Queuing reviewed work…',async fields=>{
        if(plan.server_id!==serverInfo.id)throw Error('Reopen the original server before continuing.');
        const body={plan_id:plan.id};
        for(const box of fields.querySelectorAll('[type=checkbox]:checked'))body[box.name]=true;
        const result=await api(path+'run',body);
        if(labActive(fields)&&result.id===run.id&&result.server_id===serverInfo.id)showLabRun(result);
      },labApprovals('Review and confirm each item to continue.'));
    area.querySelector('[data-continue-back]').onclick=back;
  }catch(error){
    if(labActive(loading)){
      loading.replaceChildren();
      $('#lab-error').textContent=error.message;
    }
  }
}
