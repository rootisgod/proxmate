function buildButton(label, click){
  const button=document.createElement('button');
  button.type='button';
  button.textContent=label;
  button.onclick=event=>withBusyButton(button,()=>click(event));
  return button;
}

async function loadGuidedRecipes(area){
  try{
    const recipes=await api('simple/recipes');
    if(!area.isConnected)return;
    area.hidden=!recipes.length;
    area.innerHTML='<h2>Saved builds</h2>';
    if(!recipes.length)return;
    for(const recipe of recipes){
      const row=document.createElement('div');row.className='saved-build';
      const label=document.createElement('span');label.textContent=recipe.name;
      const detail=document.createElement('small');
      detail.textContent=(recipe.os==='windows'?'Windows':linuxNames[recipe.os])+' · '+recipe.edition;
      label.append(detail);
      const remove=buildButton('Remove',async()=>{
        if(!window.confirm('Remove “'+recipe.name+'” from saved builds?'))return;
        try{await api('simple/recipes/'+encodeURIComponent(recipe.id)+'/delete',{});await loadGuidedRecipes(area)}
        catch(error){notice(error.message)}
      });
      remove.className='remove-build';
      row.append(label,buildButton('Use build',()=>repeatGuidedBuild(recipe,{recipe_id:recipe.id})),
        buildButton('Use in lab',()=>openLabDesigner(null,null,recipe.id)),remove);
      area.append(row);
    }
    filterBuildShelf(area,'Search saved builds');
  }catch(error){
    if(!area.isConnected)return;
    area.hidden=false;
    area.replaceChildren('Saved builds could not be loaded. '+error.message+' ',buildButton('Retry',()=>loadGuidedRecipes(area)));
  }
}

function saveGuidedRecipe(source,name){
  mgDialog('Save this build',wf('name','Saved build name',name||'','text','required maxlength="100"')+
    '<p>Reuse the installation source, hardware, settings and software. Choose the guest login when you build again.</p>',async values=>{
    await api('simple/recipes',{...source,name:values.name});
    $('#manage-dialog').close();
    if($('#saved-builds'))await loadGuidedRecipes($('#saved-builds'));
    showToast('Build saved to Create.');
  },'Save build');
}

async function repeatGuidedBuild(recipe,reuse,previous={}){
  const server=serverInfo.id,origin=view,fromReview=$('#manage-fields').firstElementChild;
  const windows=recipe.os==='windows';
  let defaults;
  try{defaults=await api('manage/credentials/defaults')}catch(error){notice(error.message);return}
  if(serverInfo.id!==server||view!==origin||fromReview!==$('#manage-fields').firstElementChild)return;
  const fields=wf('name','New machine name',previous.name||'','text','required maxlength="12" pattern="[A-Za-z][A-Za-z0-9\\-]{0,11}" autofocus')+
    buildLoginChoice(recipe.os,defaults,previous.build_credential_id,recipe.username)+
    (recipe.password_login?wf(windows?'password':recipe.os==='ubuntu'?'ubuntu_password':'linux_password',windows?'New Administrator password':'New guest password','','password',
      'required minlength="12" maxlength="128" autocomplete="new-password"'):'')+
    (recipe.join_user?wf('domain_name','Domain DNS name',previous.domain_name||recipe.domain_name,'text','required maxlength="253"')+
      wf('join_password','Password for '+esc(recipe.join_user)+' on the destination domain','','password','required minlength="12" maxlength="128" autocomplete="new-password"'):
      recipe.domain_name?wf('domain_name','New forest DNS name',previous.domain_name||'','text','required maxlength="253" placeholder="lab.example.test"')+
      wf('dsrm_password','Directory Services Restore Mode (DSRM) password','','password','required minlength="12" maxlength="128" autocomplete="new-password"'):'')+
    (recipe.needs_key_source?'<p>Supply the workstation key source again for this older build.</p>'+
      wf('github_username','GitHub username',previous.github_username||'','text','maxlength="39"')+wf('ssh_public_key','Or paste an SSH public key',previous.ssh_public_key||'','text','maxlength="8192"'):'')+
    (windows&&recipe.source_kind==='template'?wc('generalized','I verified this source template was prepared with Sysprep and the QEMU Guest Agent.'):'');
  mgDialog('Create another '+(recipe.purpose==='template'?'template':'VM'),
    '<p>'+esc(recipe.name||recipe.edition)+'</p>'+fields+'<p role="status" id="repeat-progress"></p>',async values=>{
    const progress=$('#repeat-progress');
    const active=()=>progress.isConnected&&$('#manage-dialog').open;
    const plan=await requestBuildReview({...values,reuse},active,message=>{progress.textContent=message});
    if(!active()||!plan)return;
    const retained=Object.fromEntries(['name','domain_name','build_credential_id','github_username','ssh_public_key']
      .filter(key=>Object.hasOwn(values,key)).map(key=>[key,values[key]]));
    mgDialog('Review new '+(recipe.purpose==='template'?'template':'VM'),buildReview(plan,windows),async confirmation=>{
      const result=await api('simple/run',{plan_id:plan.id,confirmed:!!confirmation.confirmed,risk_confirmed:!!confirmation.risk_confirmed});
      submittedBuilds(result.jobs);
      $('#manage-dialog').close();await refresh();
    },'Create '+(recipe.purpose==='template'?'template':'VM'),()=>repeatGuidedBuild(recipe,reuse,retained));
    for(const input of $('#manage-fields .build-review').querySelectorAll('[type=checkbox]'))input.required=true;
    $('#manage-fields .build-review').append(reviewedLabExport(plan));
  },'Review build');
  bindBuildLogin($('#manage-fields'));
}

function reviewRemaining(job,target,afterQueue){
  mgDialog('Review remaining tasks','<p role="status" id="recovery-progress">Checking the original machine and its saved connection…</p>',()=>{},'Checking…');
  const progress=$('#recovery-progress');
  $('#manage-submit').disabled=true;
  api('simple/recovery/plan',{job_id:job.id,target:target.target}).then(plan=>{
    if(!progress.isConnected||!$('#manage-dialog').open)return;
    const warning=plan.recovery.started?'<p>The first task below was started and may have changed the guest. Check its effects before running it again.</p>':'';
    const destination=plan.targets[0];
    const tasks='<ol>'+plan.tasks.map(t=>'<li>'+esc(t.name)+' '+esc(Object.values(t.params||{}).map(taskValueText).join(', '))+
      (t.data_disk?' · '+esc(t.data_disk.size)+' GiB NTFS · '+esc(t.data_disk.letter||'Automatic drive letter'):'')+'</li>').join('')+'</ol>';
    mgDialog('Review remaining tasks','<h3>'+esc(destination.name)+' · '+esc(target.target)+'</h3><p>'+
      'Login verified · '+esc(destination.credential_name)+' · '+esc(destination.guest_host)+'</p>'+warning+tasks+
      (plan.snapshot_before?'<p>Take a new pre-task snapshot.</p>':'')+
      (plan.finish_template?'<p>After the tasks succeed, generalize this guest and shut it down as a reusable template.</p>':'')+
      wc('confirmed','Run the listed tasks on this machine.')+(plan.dangerous?wc('risk_confirmed','I approve the effects of this run.'):''),
      async values=>{
        const run=await api('manage/run',{plan_id:plan.id,confirmed:!!values.confirmed,risk_confirmed:!!values.risk_confirmed});
        $('#manage-dialog').close();
        if(afterQueue)await afterQueue();else openJobLog(run.id);
        await refresh();
      },'Run remaining tasks');
  }).catch(error=>{if(progress.isConnected)progress.textContent=error.message});
}

function jobFollowupActions(job,log){
  log.parentElement.querySelector('.job-followups')?.remove();
  const section=document.createElement('section');section.className='job-followups';
  if(job.guidance){
    const note=document.createElement('div');note.className='job-guidance';
    const heading=document.createElement('strong');heading.textContent=job.guidance.title;
    const text=document.createElement('p');text.textContent=job.guidance.next_step;
    note.append(heading,text);section.append(note);
  }
  if(job.recovery_of)section.append(buildButton('View original run',()=>openJobLog(job.recovery_of)));
  if(job.action==='guest-updates'&&job.server_id===serverInfo?.id){
    section.append(buildButton('Open Guest updates',()=>{
      $('#editor').close();
      navigateWorkspace('updates');
    }));
  }
  if(job.reusable_build&&job.server_id===serverInfo?.id){
    const actions=document.createElement('div');actions.className='row-actions';
    actions.append(buildButton('Create another like this',()=>repeatGuidedBuild(job.reusable_build,{job_id:job.id})),
      buildButton('Save this build',()=>saveGuidedRecipe({job_id:job.id},job.target.name)),
      buildButton('Export lab',()=>composeLab([{name:job.target.name,source:{job_id:job.id}}])));
    section.append(actions);
  }
  if(job.task_recovery?.server_id===serverInfo?.id){
    for(const target of job.task_recovery?.targets||[]){
      const row=document.createElement('div');row.className='saved-build';
      const line=document.createElement('span');line.textContent=target.name+' · '+target.target;
      const detail=document.createElement('small');
      detail.textContent=target.completed+' completed · '+target.remaining+' remaining · '+target.next_task;line.append(detail);
      row.append(line,target.successor?buildButton('View recovery run',()=>openJobLog(target.successor)):
        buildButton('Review remaining tasks',()=>reviewRemaining(job,target)));
      section.append(row);
    }
  }
  if(section.childElementCount)log.before(section);
}

async function similarMachine(page,button){
  const vm=page.data;
  const source=await api('simple/machine/build-source',{...page.target,identity:vm.identity});
  if(!currentMachine(page)||!button.isConnected||$('#manage-dialog').open)return;
  const s=source.sizing, original=source.original;
  const sizes=[s.cores?s.cores+' vCPU':'',s.memory?s.memory/1024+' GiB RAM':'',s.disk?s.disk+' GiB disk':''].filter(Boolean);
  const os=vm.platform==='windows'?'windows':Object.keys(linuxNames).find(key=>vm.os?.toLowerCase().includes(key))||'';
  const choices=[['','Choose an operating system'],['windows','Windows Server'],...Object.entries(linuxNames)];
  const body=(original?mgSelect('basis','Start from',[['sizes','Current CPU, memory and system disk size'],['original','Original guided build and software']]):'')+
    '<section id="similar-sizing"><p>'+esc(sizes.join(' · ')||'No supported sizes reported.')+'</p>'+
    mgSelect('os','Operating system',choices,os)+
    '<p>Missing sizes use guided defaults. Memory rounds up to a whole GiB. Installer minimums apply. Check hardware and placement in the wizard.</p></section>'+
    (original?'<p hidden id="similar-original">Reuse the original installer, settings and software from '+esc(original.edition)+'. Check the steps and choose a guest login at review.</p>':'')+
    '<p>The new VM gets a fresh installation. Disk contents, active sessions and saved VM connections stay with the original.</p>';
  mgDialog('Create a VM like '+machineName(vm),body,async values=>{
    if(!currentMachine(page))throw Error('The selected VM changed. Reopen it from Inventory.');
    const repeat=original&&values.basis==='original';
    if(!repeat&&!values.os)throw Error('Choose an operating system.');
    if(repeat)return repeatGuidedBuild(original,{job_id:source.job_id});
    $('#manage-dialog').close();
    return openSimple(values.os,'vm','',null,null,s);
  },'Continue');
  if(original)$('#manage-fields [name=basis]').onchange=e=>{
    const repeat=e.target.value==='original';
    $('#similar-sizing').hidden=repeat;
    $('#similar-original').hidden=!repeat;
  };
}
