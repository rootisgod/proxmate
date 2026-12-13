/* Reuse the deployment dialog. Only a checked, server-bound review can queue power changes. */
function drawLabPower(panel,run){
  const controls=panel.querySelector('.lab-power');
  controls.replaceChildren();
  if(run.status!=='succeeded'||run.removed?.length||!run.machines.some(m=>m.mode==='create'&&m.owned))return;
  controls.innerHTML='<div><h3>Lab power</h3><p>Review changes to VMs created by this deployment.</p></div>'+
    '<button type="button" data-power="start">Start lab…</button>'+
    '<button type="button" data-power="restart">Restart…</button>'+
    '<button type="button" data-power="shutdown">Shut down lab…</button>';
  for(const button of controls.querySelectorAll('[data-power]')){
    button.onclick=()=>reviewLabPower(run,button.dataset.power);
  }
}

async function reviewLabPower(run,operation){
  const start=operation==='start',restart=operation==='restart';
  const title=restart?'Review lab restart':start?'Review lab startup':'Review lab shutdown';
  const path='simple/labs/runs/'+encodeURIComponent(run.id)+'/power/';
  const back=()=>showLabRun(run);
  const loading=labStep(title,'<p role="status">Checking each VM and its current power state…</p>','Back to deployment','',back);
  let plan;
  try{
    plan=await api(path+'plan',{operation});
    if(!labActive(loading))return;
    const roles=start?run.machines:[...run.machines].reverse();
    if(plan.run_id!==run.id||plan.server_id!==serverInfo.id||plan.operation!==operation||
      plan.machines.length!==roles.length||!roles.every((role,i)=>{
        const vm=plan.machines[i];
        return ['key','node','name','vmid'].every(k=>vm[k]===role[k])&&
          (role.mode==='existing'?vm.action==='existing':[operation,'unchanged'].includes(vm.action));
      }))throw Error('The deployment or server changed. Reopen the deployment and review again.');
  }catch(error){
    if(labActive(loading)){
      loading.replaceChildren();
      $('#lab-error').textContent=error.message;
    }
    return;
  }
  const changeCount=plan.machines.filter(m=>m.action===operation).length;
  const verb=restart?'Restart':start?'Start':'Shut down', action=verb+' '+changeCount+(changeCount===1?' VM':' VMs');
  const details=restart?'Running VMs shut down gracefully in the order below and start in reverse order. Stopped VMs stay off. Check service readiness after startup.':
    start?'Prerequisites start first. Proxmate waits for each VM to report that it is running. Check service readiness separately.':
    'Dependents shut down first. Each VM gets up to 120 seconds for a graceful shutdown. Proxmate never forces a stop.';
  const roles=plan.machines.map(vm=>{
    const label=vm.action==='existing'?'Existing VM · untouched':vm.action==='unchanged'?'Already '+vm.status:
      restart?'Running → restart':(vm.status==='running'?'Running → shut down':'Stopped → start');
    return '<li><div><strong>'+esc(vm.name)+'</strong><small>'+esc(vm.key)+' · '+esc(vm.node)+' / VM '+esc(vm.vmid)+
      '</small></div><span class="'+(vm.action===operation?'power-change':'')+'">'+esc(label)+'</span></li>';
  }).join('');
  const summary='<div class="lab-power-review"><h3>'+esc(plan.name)+'</h3><p>'+details+'</p><ol>'+roles+'</ol>';
  if(!changeCount){
    labStep(title,summary+'<p role="status">All created VMs are already '+(start?'running':'stopped')+'. No changes needed.</p></div>',
      'Back to deployment','',back);
    return;
  }
  const fields=labStep(title,summary+'<p>The first failure stops the job. Completed changes stay in place. Scripts will not run.</p>'+
    wc('confirmed',action+' in the listed order.')+'<button type="button" data-power-back>Back to deployment</button></div>',
    action,'Queuing lab power changes…',async area=>{
      if(serverInfo.id!==plan.server_id||!plan.id)throw Error('Reopen this deployment and review the current machines.');
      const job=await api(path+'run',{plan_id:plan.id,confirmed:true});
      if(!labActive(area))return;
      $('#lab-dialog').close();
      navigateWorkspace('jobs');
      openJobLog(job.id,verb+' lab');
      await refresh();
    },area=>{
      const confirm=area.querySelector('[name=confirmed]');
      if(confirm.checked)return true;
      $('#lab-error').textContent='Confirm the listed power changes before continuing.';
      confirm.scrollIntoView?.({block:'center'});
      confirm.focus();
      return false;
    });
  fields.querySelector('[data-power-back]').onclick=back;
}
