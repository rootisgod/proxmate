/* Keep real sign-in practice separate from the automated tests and local setup checks. */
function labExperienceRoles(run){
  return run.machines.filter(m=>m.mode==='create'&&['windows','linux'].includes(m.platform));
}

function labScenarioRows(run,items){
  const names=new Map(run.machines.map(m=>[m.key,m.name]));
  return '<ul class="lab-scenarios">'+items.map(item=>{
    const source=names.get(item.key),peer=names.get(item.peer);
    const icon={passed:'check-circle',failed:'exclamation-circle',skipped:'dash-circle'}[item.status]||
      (peer?'arrow-left-right':'pc-display');
    return '<li class="'+esc(item.status||'')+'"><span class="bi bi-'+icon+'" aria-hidden="true"></span><div>'+
      '<strong>'+esc(item.label)+'</strong><small>'+esc(source)+(peer?' → '+esc(peer):'')+'</small>'+
      (item.hint?'<p>'+esc(item.hint)+'</p>':'')+'</div>'+(item.status?'<span>'+esc(item.status)+'</span>':'')+'</li>';
  }).join('')+'</ul>';
}

function labWalkthrough(run,practice){
  if(!practice)return '';
  const roles=labExperienceRoles(run);
  const controller=roles.find(m=>m.key===practice.controller);
  if(!controller)return '';
  const members=roles.filter(m=>labService(m,'member')&&m.expected_domain===practice.domain);
  const desk=members.find(m=>!labService(m,'shares')&&!labService(m,'web'));
  const website=members.find(m=>labService(m,'web'));
  const files=members.find(m=>m.name===practice.files&&labService(m,'shares'));
  const steps=['On <strong>'+esc(controller.name)+'</strong>, open Active Directory Users and Computers. In <strong>Proxmate Practice → Finance</strong>, find Amelia Bennett. Confirm she belongs to PM-Finance.'];
  if(desk){
    steps.push('To try a real sign-in, set a new password for Amelia and enable only her account. Use the console on <strong>'+
      esc(desk.name)+'</strong> to sign in as <code>amelia.bennett@'+esc(practice.domain)+'</code>. Avoid using an administrator account for this test.');
    if(website)steps.push('In that session, open <code>http://'+esc(website.name+'.'+practice.domain)+'/</code>. Look for '+esc(practice.company)+' on the staff intranet.');
    if(files){
      const prefix='\\\\'+esc(files.name+'.'+practice.domain)+'\\';
      steps.push('In File Explorer, open <code>H:\\Welcome.txt</code> or <code>'+prefix+'Finance\\Welcome.txt</code>. Expect a welcome to Finance.');
      steps.push('Try <code>'+prefix+'HR\\Welcome.txt</code>. Expect access denied. A missing server or file does not prove that permissions work.');
    }
    steps.push('Sign out. Disable Amelia again on '+esc(controller.name)+' when you finish.');
  }
  return '<details class="lab-practice"><summary>Try it as Amelia in Finance</summary>'+
    '<p>Optional manual practice · Proxmate never sets a password or enables a practice account during testing.</p>'+
    '<ol>'+steps.map(s=>'<li>'+s+'</li>').join('')+'</ol></details>';
}

function drawLabExperience(panel,run,practice){
  const area=panel.querySelector('.lab-experience');
  if(!run.workspace||run.status!=='succeeded'||run.removed?.length||run.retired_at||!labExperienceRoles(run).length){
    area.replaceChildren();
    return;
  }
  const report=run.experience;
  const busy=['queued','running','waiting'].includes(report?.status);
  const waiting=['queued','running','waiting'].includes(run.readiness?.status);
  const items=report?.results||[],passed=items.filter(r=>r.status==='passed').length;
  const title=busy?'Testing your lab…':report?.stale?'Previous test results':report?.status==='succeeded'?
    passed+' tests passed':report?'Tests need attention':'Ready for a test?';
  const note=busy?'Results appear as each test finishes.':waiting?'Finish the setup checks first.':
    report?.stale?'Power or machine state changed. Run a fresh test.':
    report?(items.length?passed+' of '+items.length+' passed · '+labWhen(report.checked_at):'Check the test log before trying again.'):
    run.machines.some(m=>m.checks?.some(c=>['member','web','shares'].includes(c)))?
      'Check sign-in and services from the machines that use them.':'Check access to the newly created machines.';
  const wasOpen=area.querySelector('.lab-experience-results')?.open;
  area.innerHTML='<div class="lab-tools-row">'+workspaceArtwork('health','page-symbol')+
    '<div><h3>'+esc(title)+'</h3><p>'+esc(note)+'</p></div>'+
    (report?'<button type="button" data-log="'+esc(report.id)+'">Test log</button>':'')+
    (!busy&&!waiting?'<button type="button" data-test-lab>Test my lab…</button>':'')+'</div>'+
    (items.length?'<details class="lab-experience-results"'+(wasOpen||busy||report.status==='failed'?' open':'')+
      '><summary>Test results</summary>'+labScenarioRows(run,items)+'</details>':'')+
    '<div data-lab-practice>'+labWalkthrough(run,practice)+'</div>';
  const action=area.querySelector('[data-test-lab]');
  if(action)action.onclick=()=>reviewExperience(run);
}

async function reviewExperience(run){
  const path='simple/labs/runs/'+encodeURIComponent(run.id)+'/readiness/';
  const back=()=>openLabRun(run.id);
  const loading=labStep('Test my lab','<p role="status">Matching machines, network addresses and saved logins…</p>','Back to deployment','',back);
  try{
    const plan=await api(path+'plan',{mode:'experience'});
    if(!labActive(loading))return;
    const roles=labExperienceRoles(run);
    const keys=new Set(roles.map(r=>r.key));
    if(plan.mode!=='experience'||!plan.id||plan.server_id!==serverInfo.id||plan.server_id!==run.server_id||
      plan.run_id!==run.id||plan.machines.length!==roles.length||!plan.scenarios.length||
      roles.some((m,i)=>['key','name','vmid','node','platform','job_id'].some(k=>m[k]!==plan.machines[i][k])||
        m.address&&m.address!==plan.machines[i].address)||
      plan.scenarios.some(s=>!keys.has(s.key)||s.peer&&!keys.has(s.peer)))
      throw Error('The lab or a test destination changed. Reopen the deployment.');
    const users=plan.machines.map(m=>'<li><strong>'+esc(m.name)+'</strong> · '+esc(m.node)+' / VM '+esc(m.vmid)+
      ' · '+esc(m.address)+' · '+esc(m.credential_name)+'</li>').join('');
    const fields=labStep('Test '+run.name,'<div class="lab-test-review"><h3>Machines and logins</h3><ul>'+users+
      '</ul><h3>What Proxmate will test</h3>'+labScenarioRows(run,plan.scenarios)+
      '<p>Uses verified guest logins. No accounts are enabled, settings changed or snapshots taken. Interactive sign-in and user permissions can be tried separately.</p>'+
      wc('confirmed','Run these tests on the listed machines.')+'<button type="button" data-test-back>Back to deployment</button></div>',
      'Run tests','Queuing lab tests…',async area=>{
        if(plan.server_id!==serverInfo.id)throw Error('Reopen the original server before running tests.');
        const job=await api(path+'run',{plan_id:plan.id,confirmed:true});
        if(!labActive(area))return;
        showLabRun({...run,experience:{id:job.id,status:'queued',results:[]}});
        await updateLabRun($('#lab-run'));
      },labApprovals('Confirm the machines and tests first.'));
    fields.querySelector('[data-test-back]').onclick=back;
  }catch(error){
    if(labActive(loading)){loading.replaceChildren();$('#lab-error').textContent=error.message}
  }
}
