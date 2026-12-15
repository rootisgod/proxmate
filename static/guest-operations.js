/* Operations on existing, explicitly selected Proxmox guests. */
let scriptSelection;

// Both entry points select explicit VMs. A refresh may invalidate a selection, never retarget it.
function mountRunTargets(host,selection,submit){
  const server=serverInfo.id;
  const guests=mgGuests().sort((a,b)=>Number(b.status==='running')-Number(a.status==='running')||
    inventoryNames.compare(machineName(a),machineName(b)));
  const selected=selection.selected;
  const stillSelected=g=>g.status==='running'&&selected.get(machineKey(g))===machineName(g);
  const targets=()=>mgGuests().filter(stillSelected);
  const active=new Set(targets().map(machineKey));
  for(const key of selected.keys())if(!active.has(key))selected.delete(key);

  const rows=guests.map(g=>{
    const key=machineKey(g),name=machineName(g),tags=guestTags(g);
    const text=[name,key,...tags].join(' ').toLowerCase();
    return '<label class="script-target-row" data-target-text="'+esc(text)+'">'+
      '<input type="checkbox" data-run-target="'+esc(key)+'" name="target" value="'+esc(key)+'"'+
      (selected.has(key)?' checked':'')+(g.status==='running'?'':' disabled')+'>'+
      '<span class="bi bi-pc-display-horizontal" aria-hidden="true"></span>'+
      '<span><strong>'+esc(name)+'</strong><small>'+esc([key,...tags].join(' · '))+'</small></span>'+
      '<span class="pill '+esc(g.status)+'">'+esc(g.status)+'</span></label>';
  }).join('');
  host.innerHTML='<div class="script-target-toolbar"><label>Search machines'+
    '<input type="search" data-run-target-search placeholder="Name, tag, node or VM ID" autocomplete="off"></label>'+
    '<label>Show<select data-run-target-filter><option value="">All VMs</option>'+
    '<option value="running">Running</option><option value="selected">Selected</option></select></label></div>'+
    '<div class="script-target-list">'+rows+'</div>'+
    '<p class="script-count" data-no-target-matches hidden>No machines match. <button type="button" data-reset-targets>Reset filters</button></p>'+
    '<div class="script-target-footer"><span data-selection-count role="status"></span>'+
    '<button type="button" data-clear-targets>Clear selection</button>'+
    (submit?'':'<button type="button" class="primary" data-choose-run-scripts>Choose scripts</button>')+'</div>';

  const list=host.querySelector('.script-target-list');
  if(!submit)list.before(host.querySelector('.script-target-footer'));
  const search=host.querySelector('[data-run-target-search]'),filter=host.querySelector('[data-run-target-filter]');
  const count=host.querySelector('[data-selection-count]'),clear=host.querySelector('[data-clear-targets]');
  const next=submit||host.querySelector('[data-choose-run-scripts]');
  search.value=selection.query||'';
  filter.value=selection.filter||'';
  const boxes=[...list.querySelectorAll('input')];
  function update(){
    selection.query=search.value;
    selection.filter=filter.value;
    const words=search.value.trim().toLowerCase().split(/\s+/);
    let hidden=0,visible=0;
    for(const box of boxes){
      const row=box.parentElement;
      row.hidden=(filter.value==='running'&&box.disabled)||(filter.value==='selected'&&!box.checked)||
        !words.every(word=>row.dataset.targetText.includes(word));
      if(!row.hidden)visible++;
      else if(box.checked)hidden++;
    }
    host.querySelector('[data-no-target-matches]').hidden=visible!==0;
    count.textContent=selected.size+' selected'+(hidden?' · '+hidden+' hidden by filters':'');
    clear.hidden=!selected.size;
    next.disabled=!selected.size||selected.size>100;
    if(selected.size>100)count.textContent+=' · Choose up to 100';
  }
  search.oninput=filter.onchange=()=>{list.scrollTop=0;update()};
  search.onkeydown=event=>{
    if(event.key!=='Enter'||event.isComposing)return;
    event.preventDefault();
    const matches=boxes.filter(box=>!box.disabled&&!box.parentElement.hidden);
    if(matches.length===1){
      if(!matches[0].checked)matches[0].click();
      matches[0].focus();
    }
  };
  host.querySelector('[data-reset-targets]').onclick=()=>{
    search.value=filter.value='';update();search.focus();
  };
  clear.onclick=()=>{
    selected.clear();for(const box of boxes)box.checked=false;
    if(filter.value==='selected')filter.value='';
    update();search.focus();
  };
  boxes.forEach((box,i)=>box.onchange=()=>{
    if(box.checked&&!box.disabled)selected.set(box.value,machineName(guests[i]));
    else selected.delete(box.value);
    update();
  });
  update();
  return ()=>{
    const result=targets();
    if(server!==serverInfo.id||result.length!==selected.size)throw Error('The selected machines changed. Refresh and choose them again.');
    if(!result.length)throw Error('Choose at least one running VM.');
    return result;
  };
}

function renderRunScripts(){
  const heading=title('Run scripts','Choose running VMs, then pick library scripts or paste a one-off script.');
  if(!state||!mgGuests().length){
    $('#content').innerHTML=heading+(state?'<p>No virtual machines are available.</p><button data-view="create">Create machine</button>':
      '<p>Connect a Proxmox server to choose machines.</p><button data-view="server">Server connection</button>');
    return;
  }
  if(scriptSelection?.server!==serverInfo.id)scriptSelection={server:serverInfo.id,selected:new Map()};
  $('#content').innerHTML=heading+'<section class="script-targets" aria-label="Target machines"></section>';
  const read=mountRunTargets($('#content .script-targets'),scriptSelection);
  $('#content [data-choose-run-scripts]').onclick=async()=>{
    try{await openScriptRun(read())}catch(err){notice(err.message)}
  };
}

function chooseScriptTargets(taskId){
  if(!mgGuests().length)return notice('No virtual machines are available. Open Create machine to build one.');
  mgDialog('Choose machines for the script','<section class="script-targets" aria-label="Target machines"></section>',
    ()=>openScriptRun(read(),taskId),'Continue');
  const read=mountRunTargets($('#manage-fields .script-targets'),{selected:new Map()},$('#manage-submit'));
  $('#manage-fields [data-run-target-search]').focus();
}

function powerButton(guest) {
  if(!['running','stopped'].includes(guest.status))return '';
  return '<button type="button" data-guest-power="'+esc(machineKey(guest))+'">'+(guest.status==='running'?'Shut down':'Power on')+'</button>';
}

document.addEventListener('click',async event=>{
  const button=event.target.closest('[data-guest-power],[data-bulk-power]');
  if(!button)return;
  const menu=button.closest('details');
  if(menu)menu.open=false;
  try{
    if(button.dataset.bulkPower){
      await openPowerRun(button.dataset.bulkPower,mgGuests().filter(g=>machineFilters.selected.has(machineKey(g))));
    }else{
      const guest=view==='machine'&&machinePage?.data?machinePage.data:mgGuests().find(g=>machineKey(g)===button.dataset.guestPower);
      if(guest&&machineKey(guest)===button.dataset.guestPower)await openPowerRun(guest.status==='running'?'shutdown':'start',[guest]);
    }
  }catch(err){notice(err.message)}
});

function chooseRunTargets(titleText, next) {
  if (!mgGuests().length) return notice('No virtual machines are available. Open Create to build one.');
  mgDialog(titleText, targetFields(), async () => {
    const keys = new Set(selectedTargets().map(machineKey));
    const guests = mgGuests().filter(g => keys.has(machineKey(g)));
    if (!guests.length) throw Error('Select at least one machine.');
    await next(guests);
  }, 'Continue');
}

function targetSummary(guests) {
  return '<ul class="run-targets" aria-label="Selected machines">'+guests.map(g =>
    '<li><strong>'+esc(g.name || 'VM '+g.vmid)+'</strong> · '+esc(machineKey(g))+'</li>').join('')+'</ul>';
}

function reviewGuestOperation(plan, back, oneOffSource='') {
  const tasks = plan.tasks || [];
  const label = {tasks:tasks.length > 1 ? 'Run scripts' : 'Run script',start:'Power on',shutdown:'Shut down',restart:'Restart'}[plan.operation];
  const steps = tasks.map((task,i) => {
    const settings = Object.entries(task.params || {}), source = task.source || (i === 0 ? oneOffSource : '');
    return '<li><strong>' + esc(task.name) + '</strong>' + (settings.length ? '<dl class="review-grid">' +
      settings.map(([k,v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(taskValueText(v)) + '</dd>').join('') + '</dl>' : '') +
      (source ? scriptSource({body:source}) : '') + '</li>';
  }).join('');
  const fields = (steps ? '<h3>Script order</h3><ol class="reviewed-scripts">' + steps + '</ol>' : '') +
    '<h3>Target machines</h3><ul class="run-targets">'+plan.targets.map(t=>'<li><strong>'+esc(t.name||'VM '+t.vmid)+'</strong> · '+esc(machineKey(t))+
      (t.guest_host?'<small>'+esc(t.credential_name)+' · '+esc(t.guest_host)+' · '+esc(t.platform==='windows'?'WinRM':'SSH')+'</small>':'')+'</li>').join('')+'</ul>'+
    (plan.operation==='restart'?'<p>The VM will shut down gracefully and start again. Pending hardware changes may take effect.</p>':'')+
    (plan.dangerous?wc('risk_confirmed','I have reviewed and trust the selected scripts on these machines.'):'');
  mgDialog('Review '+(steps?'script run':label.toLowerCase()),fields,async values=>{
    if(plan.dangerous&&!values.risk_confirmed)throw Error('Confirm that you trust these scripts before running them.');
    await api('manage/run',{plan_id:plan.id,confirmed:true,risk_confirmed:!!values.risk_confirmed});
    if(plan.operation==='tasks')scriptSelection=null;
    $('#manage-dialog').close();view='jobs';await refresh();
    notice(label+' queued for '+plan.targets.length+' machine'+(plan.targets.length===1?'':'s')+'. Follow the job in Activity.');
  },label,back);
}

async function openPowerRun(operation,guests) {
  if(!['start','shutdown','restart'].includes(operation))throw Error('Choose a power operation.');
  const label={start:'Power on',shutdown:'Graceful shutdown',restart:'Restart'}[operation];
  if(!guests.length)return chooseRunTargets(label, selected=>openPowerRun(operation,selected));
  const wrong=guests.find(g=>g.status!==(operation==='start'?'stopped':'running'));
  if(wrong)throw Error((wrong.name||machineKey(wrong))+' is '+wrong.status+'. Select '+(operation==='start'?'stopped':'running')+' machines for this action.');
  const targets=guests.map(({node,vmid})=>({node,vmid}));
  const loading=()=>{};
  mgDialog(label,'<p role="status">Checking target machines…</p>',loading,'Review');
  setButtonBusy($('#manage-submit'),true);
  try{
    const plan=await api('manage/plan',{operation,targets});
    if(mgSave!==loading||!$('#manage-dialog').open)return;
    reviewGuestOperation(plan,()=>chooseRunTargets(label,selected=>openPowerRun(operation,selected)));
  }catch(err){
    if(mgSave===loading){
      chooseRunTargets(label,selected=>openPowerRun(operation,selected));
      $('#manage-error').textContent=err.message;
    }
  }
}

async function openScriptRun(guests=[],taskId='',draft=null) {
  if(!state){view='server';render();return}
  if(!guests.length)return chooseScriptTargets(taskId);
  if(guests.length>100)throw Error('Choose up to 100 machines per run.');
  if(isDomainChange(taskId)&&guests.length!==1)throw Error('Choose one Windows Server for a domain change.');
  const stopped=guests.find(g=>g.status!=='running');
  if(stopped)throw Error('Start '+(stopped.name||machineKey(stopped))+' before running a guest script.');
  const loading=()=>{};
  mgDialog('Run script','<p role="status">Checking machine logins and compatible scripts…</p>',loading,'Review run');
  setButtonBusy($('#manage-submit'),true);
  const active=()=>mgSave===loading&&$('#manage-dialog').open;
  try{
    const [scripts,connections,credentials]=await Promise.all(['tasks','connections','credentials'].map(k=>api('manage/'+k)));
    if(!active())return;
    const targets=guests.map(({node,vmid})=>({node,vmid}));
    const saved=targets.map(t=>connections.find(c=>machineKey(c)===machineKey(t)));
    const missing=guests.filter((_,i)=>!saved[i]);
    const known=new Set(saved.filter(Boolean).map(c=>c.platform));
    const selected=scripts.find(t=>t.id===taskId);
    if(taskId&&!selected)throw Error('This script is no longer in the library.');
    if(selected)known.add(selected.platform);
    if(missing.length){
      const {platforms}=await api('simple/software',{targets:missing.map(({node,vmid})=>({node,vmid}))});
      if(!active())return;
      for(const g of missing){const hint=platforms?.[machineKey(g)];if(hint)known.add(hint)}
    }
    if(known.size>1)throw Error('Choose machines and a script for the same operating system.');
    const platform=[...known][0]||'';
    scriptRunForm({guests,targets,scripts,credentials,missing,platform},
      draft?{...draft,os:platform||draft.os}:{os:platform,mode:'library',script:taskId,kind:'ansible',body:'',params:{}});
  }catch(err){
    if(active()){
      $('#manage-submit').removeAttribute('aria-busy');
      $('#manage-fields').innerHTML='<button type="button" data-change-targets>Choose machines</button>';
      $('#manage-fields [data-change-targets]').onclick=()=>openScriptRun([],taskId);
      $('#manage-error').textContent=err.message;
    }
  }
}

function scriptRunForm(context,draft) {
  const {guests,targets,scripts,credentials,missing,platform}=context;
  const osField=platform?'':ws('os','Guest operating system',[['','Choose Windows or Linux'],['windows','Windows'],['linux','Linux']],draft.os);
  mgDialog('Run script',targetSummary(guests)+osField+
    '<div id="run-setup"></div>',async()=>{
    if(!draft.os)throw Error('Choose the guest operating system.');
    const form=$('#manage-form'),fields=form.elements;
    const payload={targets};
    let source='';
    if(draft.mode==='library'){
      const steps=rememberLibrary();
      if(!steps.length)throw Error('Add at least one library script.');
      payload.tasks=steps.map(s=>({...s.ref,params:s.params}));
    }else{
      const params=Object.fromEntries([...form.querySelectorAll('[data-run-param]')].map(el=>[el.dataset.runParam,paramValue(el)]));
      draft.params={...params}; source=fields.body.value;
      payload.one_off={platform:draft.os,kind:fields.kind.value,body:source,
        parameters:Object.fromEntries(Object.keys(params).map(key=>[key,key])),params};
    }
    if(missing.length){
      if(fields.credential_id.value)payload.credential_id=fields.credential_id.value;
      else {
        payload.credential={platform:draft.os,username:fields.guest_username.value,password:fields.guest_password.value};
        if(fields.private_key?.value)payload.credential.private_key=fields.private_key.value;
      }
    }
    const current=mgSave;
    const plan=await api('simple/existing-plan',payload);
    if(missing.length)mg=null;
    if(mgSave===current&&$('#manage-dialog').open)
      reviewGuestOperation(plan,()=>openScriptRun(guests,draft.mode==='library'?draft.script:'',draft),source);
  },'Review run');
  const setup=$('#run-setup');
  let driveRequest,sequence;
  function rememberLibrary() {
    const steps=sequence.steps();
    draft.tasks=steps.map(s=>({...s.ref,params:Object.fromEntries(Object.entries(s.params)
      .filter(([key])=>s.item.input_types?.[key]?.type!=='password'))}));
    draft.script='';
    return steps;
  }
  function renderParams(parameters,values) {
    const entries=Object.entries(parameters), box=$('#run-params');
    box.innerHTML=entries.length?'<fieldset><legend>Parameters</legend><div class="form-grid">'+entries.map(([key,label])=>
      '<label>'+esc(label)+paramControl(null,scriptInputValue(values,key),'data-run-param="'+esc(key)+'"')+'</label>').join('')+'</div></fieldset>':'';
  }
  function scriptFields(){
    const holder=$('#run-script'), library=draft.mode==='library';
    if(library){
      const available=scripts.filter(t=>t.platform===draft.os&&(!isDomainChange(t.id)||guests.length===1));
      const refs=draft.tasks || (draft.script ? [{id:draft.script,params:draft.params}] : []);
      const steps=refs.map(s=>({ref:{id:s.id},item:available.find(t=>t.id===s.id),params:s.params})).filter(s=>s.item);
      sequence=mountScriptSequence(holder,{catalog:available,steps,runInputs:true,getOccupied:async()=>{
        try {
          driveRequest??=api('simple/drive-letters',{targets});
          return (await driveRequest).occupied;
        } catch(error) { driveRequest=null;throw error; }
      }});
    }else{
      const languages=Object.entries(scriptFormats).filter(([kind])=>kind!=='shell'||draft.os==='linux');
      holder.innerHTML=ws('kind','Language',languages,draft.kind)+'<label>Script source<textarea name="body" required maxlength="100000" rows="8" spellcheck="false"></textarea></label><small id="run-syntax-help"></small><div id="run-params"></div>';
      const body=holder.querySelector('textarea'),kind=holder.querySelector('select');body.value=draft.body;
      let lastKeys=null;
      const inputs=()=>{
        draft.body=body.value;draft.kind=kind.value;
        const keys=kind.value==='ansible'?scriptInputNames(body.value):[];
        if(JSON.stringify(keys)!==lastKeys){
          for(const input of holder.querySelectorAll('[data-run-param]'))draft.params[input.dataset.runParam]=input.value;
          renderParams(Object.fromEntries(keys.map(key=>[key,key])),draft.params);lastKeys=JSON.stringify(keys);
        }
        $('#run-syntax-help').textContent=kind.value==='ansible'?'Paste a guest task list. Use {{ proxmate_inputs.name }} for a run parameter.':kind.value==='powershell'&&draft.os==='linux'?'PowerShell on Linux requires pwsh in the guest.':'';
      };
      body.oninput=kind.onchange=inputs;inputs();
    }
  }
  function setupFields(){
    if(!draft.os){setup.replaceChildren();return}
    setup.innerHTML='<div class="script-run-mode" role="group" aria-label="Script source">'+
      [['library','Library script'],['once','One-off script']].map(([mode,label])=>'<button type="button" data-run-mode="'+mode+'" aria-pressed="'+(mode===draft.mode)+'">'+label+'</button>').join('')+
      '</div><div id="run-script"></div><div id="run-login"></div>';
    for(const button of setup.querySelectorAll('[data-run-mode]'))button.onclick=()=>{
      if(button.dataset.runMode===draft.mode)return;
      if(draft.mode==='library')rememberLibrary();
      else for(const el of setup.querySelectorAll('[data-run-param]'))draft.params[el.dataset.runParam]=paramValue(el);
      draft.mode=button.dataset.runMode;
      for(const other of setup.querySelectorAll('[data-run-mode]'))other.setAttribute('aria-pressed',String(other===button));
      scriptFields();
    };
    scriptFields();
    const login=$('#run-login');
    if(!missing.length){login.innerHTML='<p>Using the saved guest login for each machine.</p>';return}
    const allowed=credentials.filter(c=>c.platform===draft.os);
    const choices=[['','Enter a new login'],...allowed.map(c=>[c.id,c.name+' · '+c.username])];
    login.innerHTML='<fieldset><legend>Missing guest login</legend><p>'+missing.map(g=>esc(g.name||machineKey(g))).join(', ')+
      '</p>'+ws('credential_id','Login to save for these machines',choices,allowed.length===1?allowed[0].id:'')+
      '<div class="form-grid" id="run-new-login">'+wf('guest_username','Username',draft.os==='windows'?'Administrator':'ubuntu','text','required autocomplete="off"')+
      wf('guest_password','Password','','password','autocomplete="new-password"')+
      (draft.os==='linux'?mgArea('private_key','SSH private key (optional)'):'')+'</div></fieldset>';
    const chooser=login.querySelector('select');
    const toggle=()=>{
      const area=$('#run-new-login');area.hidden=Boolean(chooser.value);
      area.querySelectorAll('input,textarea').forEach(el=>el.disabled=area.hidden);
      area.querySelector('[name=guest_password]').required=draft.os==='windows';
    };
    chooser.onchange=toggle;toggle();
  }
  const os=$('#manage-form').elements.os;
  if(os)os.onchange=()=>{draft.os=os.value;draft.script='';draft.tasks=[];draft.kind='ansible';draft.params={};setupFields()};
  setupFields();
}
