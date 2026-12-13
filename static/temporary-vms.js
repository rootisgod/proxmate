/* A lifetime applies to just this build. The clock begins after verification. */
const lifetimeChoices=[[1,'1 hour'],[4,'4 hours'],[8,'8 hours'],[24,'1 day'],[72,'3 days'],[168,'1 week']];
const lifetimeLabel=hours=>lifetimeChoices.find(([n])=>n===Number(hours))?.[1]||'';
function lifetimeFields(draft){
  if(draft.purpose!=='vm')return '';
  return '<div id="lifetime">'+ws('lifetime','Keep this VM', [['','Until I remove it'],...lifetimeChoices],draft.lifetime||'')+
    '<div id="lifetime-choice" hidden>'+ws('expiry','When time is up',[['shutdown','Shut down and keep disks'],['delete','Shut down and delete VM']],draft.expiry||'shutdown')+
    '<small id="lifetime-help"></small></div></div>';
}

function updateLifetime(fields,count){
  const host=$('#lifetime');
  if(!host)return;
  host.hidden=count!==1;
  if(host.hidden)fields.lifetime.value='';
  const enabled=!!fields.lifetime.value;
  if(!enabled)fields.expiry.value='shutdown';
  $('#lifetime-choice').hidden=!enabled;
  fields.expiry.disabled=!enabled;
  const deleting=fields.expiry.value==='delete';
  $('#lifetime-help').classList.toggle('expiry-danger',deleting);
  $('#lifetime-help').textContent=deleting?'Permanently removes this VM and its disks. You’ll confirm the name at review.':'The clock starts when the build succeeds. Extend the timer or keep the VM from Home.';
}

function lifetimeReview(plan){
  if(!plan.temporary)return '';
  const {action,hours}=plan.temporary,name=plan.machines[0].name;
  const deleting=action==='delete',when=lifetimeLabel(hours);
  return '<div class="expiry-review'+(deleting?' deleting':'')+'"><strong><i class="bi bi-clock" aria-hidden="true"></i> Temporary VM · '+when+'</strong>'+
    '<p>The clock starts after a successful build. Extend or cancel in Schedules before the action queues. Saving this build leaves out the timer.</p>'+
    wc('temporary_confirmed',deleting?'Shut down and permanently delete '+esc(name)+' and its disks after '+when+'.':'Shut down '+esc(name)+' after '+when+' and keep its disks.')+
    (deleting?wf('delete_name','Type <strong>'+esc(name)+'</strong> to approve deletion','','text','required autocomplete="off" spellcheck="false"'):'')+'</div>';
}

function lifetimeRemaining(due){
  const minutes=Math.ceil((due*1000-Date.now())/60000);
  if(minutes<1)return 'Due now · check Activity';
  if(minutes<60)return minutes+' min left';
  if(minutes<1440)return Math.floor(minutes/60)+'h '+(minutes%60)+'m left';
  return Math.floor(minutes/1440)+'d '+Math.floor((minutes%1440)/60)+'h left';
}

function timerRow(t){
  const deleting=t.temporary.action==='delete';
  return '<div class="temporary-row'+(deleting?' deleting':'')+'"><div><strong><i class="bi bi-clock" aria-hidden="true"></i> '+esc(t.label)+'</strong>'+
    '<small>'+esc(reportTime(t.due))+' · <span data-due="'+esc(t.due)+'">'+esc(lifetimeRemaining(t.due))+'</span></small></div>'+
    '<div class="row-actions"><button type="button" data-extend="'+esc(t.id)+'">Extend</button>'+
    '<button type="button" data-keep="'+esc(t.id)+'">Keep VM</button></div></div>';
}

function updateCountdowns(){
  for(const span of document.querySelectorAll('.temporary-row [data-due]')){
    const text=lifetimeRemaining(Number(span.dataset.due));
    if(span.textContent!==text)span.textContent=text;
  }
}

function bindLifetimeControls(host,timers,refreshTimers){
  const selected=serverInfo.id;
  for(const button of host.querySelectorAll('[data-keep],[data-extend]')){
    const extend=button.hasAttribute('data-extend');
    const timer=timers.find(t=>t.id===(button.dataset.extend||button.dataset.keep));
    if(!timer?.temporary)continue;
    button.onclick=()=>{
      if(serverInfo.id!==selected)return notice('Server changed. Reopen Schedules.');
      mgDialog(extend?'Extend timer':'Keep VM',
        '<p><strong>'+esc(timer.label)+'</strong> · '+esc(reportTime(timer.due))+'</p>'+
        (extend?ws('hours','Add time',lifetimeChoices,4)+'<p id="new-expiry" role="status"></p>':
          '<p>Cancel this timer. The VM and its disks will stay as they are.</p>'),async values=>{
          if(serverInfo.id!==selected||!serverInfo.connected)throw Error('Server changed. Reopen Schedules.');
          const body={id:timer.id,confirmed:true};
          if(extend)Object.assign(body,{due:timer.due,hours:Number(values.hours)});
          const next=await api('simple/timers/'+(extend?'extend':'cancel'),body);
          $('#manage-dialog').close();
          if(host.isConnected&&serverInfo.id===selected)refreshTimers(next);
          notice(extend?'New deadline · '+reportTime(next.due):'Timer cancelled. The VM is yours to keep.');
        },extend?'Extend timer':'Keep VM');
      if(extend){
        const input=$('#manage-fields [name=hours]');
        input.onchange=()=>{$('#new-expiry').textContent='New deadline · '+reportTime(timer.due+Number(input.value)*3600)};
        input.onchange();
      }
    };
  }
}
