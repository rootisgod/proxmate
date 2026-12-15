/* A deployment is a destination. Only use addresses and identities checked on this server. */
function deploymentRoute(){
  return /^#labs\/runs\/([A-Za-z0-9_-]{1,80})$/.exec(location.hash)?.[1];
}

function labService(role,name){
  return role.services?.includes(name)||role.checks?.includes(name);
}

function labDestinationLabel(role,live){
  const has=name=>labService(role,name);
  if(live?.template)return 'Template';
  if(has('domain'))return 'Domain controller';
  if(has('shares'))return 'File server';
  if(has('web'))return 'Web server';
  if(has('postgres'))return 'PostgreSQL';
  if(has('mariadb'))return 'MariaDB';
  if(has('dns'))return 'DNS server';
  if(has('member'))return /^desk/i.test(role.key)?'Practice desktop':'Domain member';
  return {windows:'Windows',linux:'Linux'}[live?.platform||role.platform]||'Virtual machine';
}

function labConnectionLink(link,label,machine){
  link.className='lab-launch';
  link.textContent=label+' ↗';
  link.setAttribute('aria-label',label+' · '+machine+' (new tab)');
  return link.outerHTML;
}

function labDestination(run,role,live){
  const removed=run.removed?.includes(role.key);
  const matched=!removed&&live?.match==='matched';
  const active=matched&&live.power==='running'&&!live.template&&!live.locked;
  const name=matched&&live.name||role.name;
  const address=active&&live.address;
  const label=labDestinationLabel(role,live);
  const target=matched?{node:role.node,vmid:role.vmid,identity:live.identity}:null;
  const actions=[];
  if(active){
    if(live.website&&run.network?.mode!=='isolated'){
      const site=document.createElement('a');
      site.href=live.website;site.target='_blank';site.rel='noopener noreferrer';
      actions.push(labConnectionLink(site,'Open website',name));
    }
    const kind={windows:'rdp',linux:'ssh'}[live.platform];
    if(kind&&address&&!live.busy){
      const link=browserLink(kind,target,run.server_id,'lab-launch');
      actions.push(labConnectionLink(link,kind==='rdp'?(role.rdp===false?'Try desktop':'Open desktop'):'SSH terminal',name));
    }
    actions.push(labConnectionLink(vmConsoleLink({run_id:run.id,job_id:role.job_id},run.server_id),'Console',name));
  }
  const power=removed?'Removed':matched?(live.locked?'Locked':live.template?'Template':live.power):
    ({changed:'Identity changed',moved:'Moved',missing:'Missing',unavailable:'Unavailable',
      unrecorded:role.owned?'Check identity':role.status==='blocked'?'Not started':role.status}[live?.match]||'Unknown');
  const title=matched?'<button type="button" data-live-machine="'+esc(role.key)+'" aria-label="Machine details for '+esc(name)+'">'+esc(name)+'</button>':esc(name);
  const description=[label,address,role.node+' / '+role.vmid];
  if(role.mode==='existing')description.push('Existing VM');
  if(matched&&live.busy)description.push('Job in progress');
  if(active&&role.rdp===false)description.push('RDP not enabled at setup');
  if(active&&live.website&&run.network?.mode==='isolated')description.push('Open http://'+address+'/ inside the lab');
  if(active&&!live.busy&&!address)description.push(live.address_changed?
    'Address changed · expected '+role.address+' · check the console':'Waiting for a guest address');
  if(!matched&&!removed&&role.owned)description.push('Check in Inventory');
  return '<article class="lab-destination"><div><div class="lab-live-title"><h4>'+title+'</h4><span class="lab-power-state '+
    (active?'online':!matched&&!removed&&role.owned?'attention':'')+'">'+esc(power)+'</span></div><small>'+
    description.filter(Boolean).map(esc).join(' · ')+'</small></div><div class="lab-launchers">'+actions.join('')+'</div></article>';
}

async function loadLabDestinations(panel,run){
  const area=panel.querySelector('.lab-destinations');
  const revision=area._revision=(area._revision||0)+1;
  const current=()=>labActive(panel)&&revision===area._revision&&panel._run===run&&serverInfo?.id===run.server_id;
  if(!run.workspace||run.retired_at||!run.machines.some(m=>m.owned||m.mode==='existing')||!current()){
    area.replaceChildren();
    return;
  }
  if(!area.children.length)area.innerHTML='<p role="status">Checking power and connection details…</p>';
  else area.setAttribute('aria-busy','true');
  try{
    const result=await api('simple/labs/runs/'+encodeURIComponent(run.id)+'/workspace',{});
    if(!current())return;
    if(result.id!==run.id||result.server_id!==run.server_id||result.machines.length!==run.machines.length||
       run.machines.some((r,i)=>r.key!==result.machines[i].key||r.job_id!==result.machines[i].job_id))
      throw Error('The deployment changed. Refresh status to check the current machines.');
    const practice=result.practice;
    const walkthrough=panel.querySelector('[data-lab-practice]');
    if(walkthrough&&practice&&!walkthrough.children.length)walkthrough.innerHTML=labWalkthrough(run,practice);
    const domain=practice?.domain||run.machines.find(m=>m.expected_domain)?.expected_domain;
    const heading=practice?.company||domain||'Your machines';
    const info=practice?esc(domain)+' · '+esc(practice.employees)+' practice accounts start disabled':
      domain?'Lab domain':'Select a machine name for settings and backups';
    const time=new Date(result.checked_at*1000).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
    const focus=area.contains(document.activeElement)?document.activeElement.getAttribute('aria-label'):null;
    area.innerHTML='<header>'+workspaceArtwork(practice?'home':'topology','lab-access-art')+
      '<div><h3>'+esc(heading)+'</h3><small>'+info+'</small></div><small>Checked '+esc(time)+'</small></header>'+
      run.machines.map((m,i)=>labDestination(run,m,result.machines[i])).join('');
    area.onclick=event=>{
      const button=event.target.closest('[data-live-machine]');
      if(!button||!current())return;
      const index=run.machines.findIndex(m=>m.key===button.dataset.liveMachine);
      const role=run.machines[index],live=result.machines[index];
      if(live?.match!=='matched')return;
      $('#lab-dialog').close();
      openMachine({node:role.node,vmid:role.vmid},true,{expectedIdentity:live.identity,reviewedIdentity:live.reviewed_identity});
    };
    if(focus)[...area.querySelectorAll('[aria-label]')].find(b=>b.getAttribute('aria-label')===focus)?.focus({preventScroll:true});
  }catch(error){
    if(current())area.innerHTML='<p role="status">'+esc(error.message)+' Use Refresh status to try again.</p>';
  }finally{
    if(revision===area._revision)area.removeAttribute('aria-busy');
  }
}
