function homeGuest(guest,detail=''){
  const key=esc(machineKey(guest)),running=guest.status==='running';
  const subtitle=[guest.node,'VM '+guest.vmid,detail,maintenanceUntil(guest)?'In maintenance':''].filter(Boolean).join(' · ');
  return '<div class="home-row">'+guestStar(guest)+
    '<button class="home-entry" data-machine="'+key+'"><span class="home-glyph bi bi-'+guestIcon(guest)+'" aria-hidden="true"></span>'+
    '<span><strong>'+esc(machineName(guest))+'</strong><small>'+esc(subtitle)+'</small></span></button>'+
    '<span class="home-status '+(running?'online':'')+'">'+esc(guest.status)+'</span>'+
    (running?'<button type="button" data-remote="'+key+'" aria-label="Connect to '+esc(machineName(guest))+'">Connect</button>':
      '<button type="button" data-machine="'+key+'">Open</button>')+'</div>';
}

function homeActivity(){
  const active=jobs.filter(activeJob);
  const recent=jobs.filter(job=>!activeJob(job)).slice(0,Math.max(0,4-active.length));
  const summary=activityError?'Activity unavailable':active.length?active.length+' in progress':'Queue idle';
  return '<div class="home-heading"><h2>Activity</h2><button data-view="jobs">View all</button></div>'+
    '<p class="home-sub">'+esc(summary)+'</p>'+
    (activityError?'':active.slice(0,4).concat(recent).map(job=>{
      const name=job.target?.name||job.target?.filename||job.targets?.[0]?.name||job.target?.node;
      const date=new Date((job.updated||job.created)*1000);
      const detail=[name,Number.isFinite(date.getTime())?date.toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):''].filter(Boolean).join(' · ');
      return '<button class="home-job" data-log="'+esc(job.id)+'"><span><strong>'+esc(jobLabel(job))+'</strong><small>'+esc(detail)+'</small></span>'+
        '<span class="pill '+esc(job.status)+'">'+esc(job.status)+'</span></button>';
    }).join(''))+(active.length>4?'<small>And '+(active.length-4)+' more in Activity</small>':'');
}

function homeCapacity(guests){
  const nodes=state.resources.filter(r=>r.type==='node'),online=nodes.filter(n=>n.status==='online');
  const running=guests.filter(g=>g.status==='running').length;
  const fraction=metric=>online.reduce((peak,node)=>{
    const sample=usageFraction(node,metric);
    return sample!=null&&(!peak||sample>peak.value)?{value:sample,node:node.node}:peak;
  },null);
  const meter=(label,metric)=>{
    const peak=fraction(metric);
    return '<div class="home-load"><span>'+label+'</span><strong>'+(peak?Math.round(peak.value*100)+'%':'—')+'</strong>'+
      (peak?'<meter value="'+Math.min(1,peak.value)+'" min="0" max="1" high=".85" optimum=".4" aria-label="'+label+' on '+esc(peak.node)+'"></meter>'+
        '<small>'+esc(peak.node)+'</small>':'<small>No sample</small>')+'</div>';
  };
  const offline=nodes.length-online.length;
  const issueCount=state.resources.filter(r=>r.type==='storage'&&['unavailable','inactive','offline'].includes(r.status)).length;
  const warnings=[offline?offline+' offline node'+(offline===1?'':'s'):'',issueCount?issueCount+' unavailable storage location'+(issueCount===1?'':'s'):''].filter(Boolean);
  return '<section class="home-capacity panel" aria-label="Lab overview"><div class="home-numbers">'+
    '<button data-view="machines"><span class="home-count">'+running+' <small>/ '+guests.length+'</small></span><span>VMs running</span></button>'+
    '<button data-view="health"><span class="home-count">'+online.length+' <small>/ '+nodes.length+'</small></span><span>Nodes online</span></button>'+
    meter(online.length>1?'Highest CPU':'CPU','cpu')+meter(online.length>1?'Highest RAM':'RAM','mem')+'</div>'+
    (warnings.length?'<button data-view="health" class="home-warning"><i class="bi bi-exclamation-triangle" aria-hidden="true"></i> '+
      esc(warnings.join(' · '))+'<span>Check Health →</span></button>':'')+'</section>';
}

function homeLaunchers(){
  const entries=[['create','Create machine','Guided setup'],['labs','Lab blueprints','Start from a design'],['run-scripts','Run scripts','Configure guests'],['health','Health','Check your lab']];
  return '<nav class="home-launchers" aria-label="Quick actions">'+entries.map(([key,name,detail])=>{
    const tag=key==='labs'?'a':'button';
    return '<'+tag+' '+(tag==='a'?'href="#labs/blueprints"':'data-view="'+key+'"')+'>'+
      workspaceArtwork(key,'home-art')+'<span><strong>'+name+'</strong><small>'+detail+'</small></span></'+tag+'>';
  }).join('')+'</nav>';
}

async function homeDeployments(section){
  try{
    const rows=await api('simple/labs/runs');
    if(!section.isConnected)return;
    const runs=rows.filter(r=>r.workspace&&(!r.retired_at||labNetworkRemains(r))&&r.server_id===serverInfo.id).slice(0,3);
    if(!runs.length)return;
    section.innerHTML='<div class="home-heading"><h2>Recent labs</h2><a href="#labs/runs">All deployments</a></div>'+
      runs.map(run=>{
        const status=labStatus(run);
        return '<div class="home-row"><a class="home-entry" href="#labs/runs/'+encodeURIComponent(run.id)+'">'+
          '<span class="home-glyph bi bi-diagram-3" aria-hidden="true"></span><span><strong>'+esc(run.name)+'</strong>'+
          '<small>'+esc(run.machines.map(m=>m.name).join(' · '))+'</small>'+labTimerNotice(run)+'</span></a>'+
          '<span class="pill '+esc(status.status)+'">'+esc(status.label)+'</span></div>';
      }).join('');
    section.hidden=false;
  }catch{
    if(section.isConnected){
      section.hidden=false;
      section.innerHTML='<p>Recent labs unavailable. <a href="#labs/runs">Open deployments</a></p>';
    }
  }
}

async function homeSavedPacks(root){
  if(!Object.values(preference('packs')).some(value=>value===true))return;
  try{
    const rows=await api('simple/labs/packs');
    if(!root.isConnected)return;
    const pins=rows.filter(row=>preference('packs')[row.id]===true);
    if(pins.length)root.querySelector('.home-welcome')?.remove();
    root.querySelector('.home-lab-pins').innerHTML=pins.map(r=>
      '<div class="home-row">'+packStar(r)+'<button class="home-entry" data-home-pack="'+esc(r.id)+'">'+
      '<span class="home-glyph bi bi-box-seam" aria-hidden="true"></span><span><strong>'+esc(r.name)+'</strong><small>Saved lab · '+
      r.machine_count+(r.machine_count===1?' machine':' machines')+'</small></span></button>'+
      '<button data-home-pack="'+esc(r.id)+'">Set up</button></div>').join('');
  }catch{
    if(root.isConnected)root.querySelector('.home-lab-pins').innerHTML='<p>Could not read saved labs. <a href="#labs">Open Labs</a></p>';
  }
}

async function homeTimers(section){
  try{
    const rows=await api('simple/timers');
    if(!section.isConnected||!Array.isArray(rows))return;
    const timers=rows.filter(t=>t.enabled).sort((a,b)=>a.due-b.due);
    if(!timers.length)return;
    section.hidden=false;
    section.innerHTML='<div class="home-heading"><h2>Coming up</h2><button data-view="schedules">Schedules</button></div>'+
      timers.slice(0,4).map(t=>t.temporary?timerRow(t):'<div class="home-due"><strong>'+esc(t.label)+'</strong><small>'+esc(reportTime(t.due))+'</small></div>').join('');
    bindLifetimeControls(section,timers,renderHome);
  }catch{
    if(section.isConnected){section.hidden=false;section.innerHTML='<p>Timers unavailable. <a href="#schedules">Check schedules</a></p>'}
  }
}

function renderHome(){
  if(!state||!serverInfo?.connected)return;
  const guests=mgGuests(), prefs=preference('preferences');
  const favourites=guests.filter(guest=>guestPreference(guest).favourite).sort((a,b)=>inventoryNames.compare(machineName(a),machineName(b)));
  const previous=preference('recent');
  const recent=guests.filter(guest=>previous[machineKey(guest)]?.name===machineName(guest))
    .sort((a,b)=>previous[machineKey(b)].when-previous[machineKey(a)].when);
  const list=(recent.length?recent:guests.filter(g=>g.status==='running'&&!favourites.includes(g)).sort((a,b)=>(a.uptime??Infinity)-(b.uptime??Infinity))).slice(0,5);
  const sub=recent.length?'Recent connections':'Running machines';
  const root=document.createElement('div');
  root.className='home-workspace';
  root.innerHTML=title('Home','Your lab at a glance.',
    '<label class="check home-start"><input type="checkbox" id="home-start" '+(prefs.startHome?'checked':'')+'> Open on startup</label>')+
    homeCapacity(guests)+homeLaunchers()+
    '<div class="home-columns"><div><section class="home-panel panel"><div class="home-heading"><h2>Favourites</h2>'+
    '<button data-view="machines">Inventory</button></div><div class="home-lab-pins"></div>'+
    (favourites.length?favourites.map(g=>homeGuest(g)).join(''):
      '<p class="home-welcome"><span class="bi bi-star" aria-hidden="true"></span> Use the star beside a VM or saved lab to keep it here.</p>')+
    '</section><section class="home-panel panel" '+(!list.length&&favourites.length?'hidden':'')+'><div class="home-heading"><h2>'+sub+'</h2>'+
    (recent.length?'<button data-forget-recent>Clear history</button>':'<button data-view="machines">View all</button>')+'</div>'+
    (list.map(g=>{
      const item=previous[machineKey(g)];
      const label=recent.length&&Number.isFinite(item.when)?String(item.kind).toUpperCase()+' · '+new Date(item.when).toLocaleString([],{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'';
      return homeGuest(g,label);
    }).join('')||'<p>No running VMs. <a href="#create">Create a machine</a></p>')+
    '</section></div><div><section id="home-deployments" class="home-panel panel" hidden></section>'+
    '<section id="home-timers" class="home-panel panel" hidden></section>'+
    '<section class="home-panel panel">'+homeActivity()+'</section></div></div>';
  $('#content').replaceChildren(root);
  $('#home-start').onchange=e=>savePreference('preferences',{...preference('preferences'),startHome:e.target.checked});
  root.onclick=event=>{
    if(event.target.closest('[data-forget-recent]')){savePreference('recent',{});renderHome()}
    const pack=event.target.closest('[data-home-pack]');
    if(pack)openSavedPack(pack.dataset.homePack);
  };
  homeSavedPacks(root);
  homeDeployments($('#home-deployments'));
  homeTimers($('#home-timers'));
}
