// Reports are point-in-time reads. Polling Activity must not start fresh guest checks.
const reportLevels={urgent:'Attention',review:'Review',unknown:'Incomplete',info:'For information'};
const reportCategories={machines:'Temporary VMs',access:'Guest access',network:'Network',backups:'Backups',snapshots:'Snapshots',storage:'Storage',labs:'Labs',jobs:'Activity'};
const reportTime=stamp=>new Date(stamp*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});

function reportEmpty(title,filtered){
  return '<div class="report-empty"><h2>'+esc(title)+'</h2>'+
    (filtered?'<button type="button" data-report-clear>Clear filters</button>':'')+'</div>';
}

function bindReportFilters(area,draw,reset){
  const filters=area.querySelector('.report-filters');
  // Search also emits change on blur. Redrawing between pointer-down and click
  // would discard the action the operator just pressed.
  filters.oninput=event=>{if(event.target.matches('input'))draw()};
  filters.onchange=event=>{if(event.target.matches('select'))draw()};
  area.onclick=event=>{
    if(event.target.closest('[data-report-clear]')){
      for(const field of filters.querySelectorAll('[data-filter]'))field.value='';
      reset();draw();
      filters.querySelector('input').focus();
    }
  };
  draw();
}

function findingAction(item,report){
  if(item.category==='backups'&&!item.vmid&&report.coverage){
    return report.backups.unknown?'<button type="button" data-coverage="unknown">Show unknown VMs</button>':
      '<button type="button" data-coverage="all">View backups</button>';
  }
  if(item.job_id)return '<button type="button" data-log="'+esc(item.job_id)+'">View log</button>';
  if(item.vmid){
    const label={overview:'Open VM',network:'Network',hardware:'Hardware',snapshots:'Snapshots',backups:'Backups'}[item.tab];
    return '<a href="'+esc(reportMachineUrl(item,report.server_id,item.tab))+'">'+label+' <span aria-hidden="true">→</span></a>';
  }
  const label={machines:'Inventory',schedules:'Timers',topology:'Network map',overview:'Cluster overview'}[item.view];
  return label?'<button type="button" data-view="'+item.view+'">'+label+'</button>':'';
}

function findingRow(item,report){
  const target=[item.node,item.name,item.vmid?'VM '+item.vmid:'',item.due?reportTime(item.due):'',item.updated?reportTime(item.updated):''].filter(Boolean).join(' · ');
  return '<li class="health-item is-'+item.level+'">'+
    '<span class="health-level">'+reportLevels[item.level]+'</span><div>'+
    (target?'<small>'+esc(target)+'</small>':'')+'<h3>'+esc(item.title)+'</h3><p>'+esc(item.detail)+'</p></div>'+
    findingAction(item,report)+'</li>';
}

function storageMeter(store){
  const level=store.percent>=95?'urgent':store.percent>=85?'review':'ok';
  const label=store.storage+' · '+(store.shared?'Shared':store.node);
  return '<div class="store-meter is-'+level+'"><div><strong>'+esc(label)+'</strong><span>'+store.percent+'%</span></div>'+
    '<progress aria-label="'+esc(label+' used')+'" max="100" value="'+Math.min(100,store.percent)+'"></progress>'+
    '<small>'+inventorySize(Math.max(0,store.total-store.used))+' free of '+inventorySize(store.total)+'</small></div>';
}

function showHealth(area,report){
  let level='',showMaintenance=false;
  const quiet=item=>item.vmid&&['review','info'].includes(item.level)&&maintenanceUntil(item);
  const cards=Object.entries(reportLevels).map(([key,label])=>
    '<button type="button" data-level="'+key+'" class="is-'+key+'" aria-pressed="false"><strong>'+report.counts[key]+'</strong><span>'+label+'</span></button>').join('');
  const categories=Object.entries(reportCategories).filter(([key])=>report.findings.some(item=>item.category===key));
  const {found=0,missing=0,unknown=0}=report.backups;
  const available=report.storage.length;
  const meters='<div class="store-meters">'+report.storage.slice(0,3).map(storageMeter).join('')+'</div>'+
    (available>3?'<details class="other-stores"><summary>Show '+(available-3)+' more storage locations</summary>'+
      '<div class="store-meters">'+report.storage.slice(3).map(storageMeter).join('')+'</div></details>':'');
  area.innerHTML='<div class="health-counters" role="group" aria-label="Filter by priority">'+cards+'</div>'+
    '<section class="capacity-overview"><div><h2>Storage &amp; backups</h2>'+
    '<span>'+found+' VM'+(found===1?'':'s')+' with archives · '+missing+' missing · '+unknown+' unknown</span>'+
    (report.coverage?'<button type="button" data-coverage="all">View backups</button>':'')+'</div>'+
    (available?meters:'<p>Storage capacity unavailable.</p>')+'</section>'+
    '<div class="report-filters">'+reportSearch('VM, node or finding')+
    reportSelect('category','Category','All categories',categories)+'</div>'+
    '<div class="report-result-count" role="status"></div><div class="health-results"></div>'+
    '<details class="health-method"><summary>What do these checks cover?</summary>'+
    '<p>Capacity warnings start at 85% used. 95% or more needs attention. Stopped VMs show configured sizes. Detached disks can still contain important data.</p>'+
    '<p>Archives match by VM ID. Confirm their contents before recovery. Backups and snapshots are flagged after seven days. Snapshots with pending expiry are excluded. An incomplete storage check leaves coverage unknown.</p>'+
    '<p>Guest checks use agent reports and saved address matches. No remote logins or application tests run. Activity covers up to 100 recent failed, interrupted or blocked jobs from the past seven days for this server.</p></details>';
  const buttons=area.querySelectorAll('[data-level]');
  const reset=()=>{level='';buttons.forEach(b=>b.setAttribute('aria-pressed','false'))};
  function draw(){
    const category=reportFilter(area,'category'),q=reportFilter(area,'search').toLowerCase();
    const filtered=!!(category||q||level);
    const matches=report.findings.filter(item=>(!level||level===item.level)&&(!category||category===item.category)&&
      (!q||[item.title,item.detail,item.name,item.node,item.vmid,reportCategories[item.category]].join(' ').toLowerCase().includes(q)));
    const muted=matches.filter(quiet).length;
    const items=showMaintenance?matches:matches.filter(item=>!quiet(item));
    const sections=new Map();
    for(const item of items){
      if(!sections.has(item.category))sections.set(item.category,[]);
      sections.get(item.category).push(item);
    }
    area.querySelector('.report-result-count').innerHTML=items.length+' of '+report.findings.length+' findings across '+report.machines.length+' VMs'+
      (muted?'<button type="button" data-health-quiet>'+(showMaintenance?'Hide ':'Show ')+muted+' in maintenance</button>':'')+
      (filtered?'<button type="button" data-report-clear>Clear filters</button>':'');
    area.querySelector('.health-results').innerHTML=[...sections.entries()].map(([key,rows])=>{
      const html=list=>'<ul>'+list.map(item=>findingRow(item,report)).join('')+'</ul>';
      return '<section class="health-group"><h2>'+reportCategories[key]+' <small>'+rows.length+'</small></h2>'+html(rows.slice(0,4))+
        (rows.length>4?'<details><summary>Show '+(rows.length-4)+' more</summary>'+html(rows.slice(4))+'</details>':'')+'</section>';
    }).join('')||reportEmpty(muted?'Routine findings hidden during maintenance':filtered?'No matching findings':'No issues found in the available data',false);
  }
  area.addEventListener('click',event=>{
    if(event.target.closest('[data-health-quiet]')){showMaintenance=!showMaintenance;draw();return}
    const link=event.target.closest('[data-coverage]');
    if(link)openBackupReport(report.coverage,link.dataset.coverage);
  });
  buttons.forEach(b=>b.onclick=()=>{
    const next=b.dataset.level;
    if(level===next)reset();
    else{level=next;buttons.forEach(other=>other.setAttribute('aria-pressed',String(other===b)))}
    draw();
  });
  bindReportFilters(area,draw,reset);
  // Redisplay expiring preferences against this report without repeating guest checks.
  area.refreshMaintenance=()=>{
    if(!area.isConnected)return;
    draw();
    recordExpiry();
  };
  function recordExpiry(){
    const times=report.findings.map(quiet).filter(Boolean);
    area.nextMaintenanceEnd=times.length?Math.min(...times):Infinity;
  }
  recordExpiry();
}

function renderLabInsights(mode){
  if(!state||!serverInfo?.connected)return;
  const existing=$('#lab-report');
  if(existing?.dataset.mode===mode&&existing.dataset.revision===String(refreshVersion))return;
  const health=mode==='health',server=serverInfo.id;
  const heading=health?'Health':'Network map';
  const sub=health?'Check storage, backups and guest access across your lab.':'See which VMs share a bridge, VLAN or address.';
  $('#content').innerHTML=title(heading,sub,'<span class="report-stamp"></span>')+
    '<div id="lab-report" class="lab-report '+mode+'" data-mode="'+mode+'" data-revision="'+refreshVersion+'"></div>';
  const area=$('#lab-report');
  const current=()=>area.isConnected&&view===mode&&serverInfo?.id===server;
  async function read(){
    const status=health?'Checking storage, backups, snapshots and guest agents…':'Reading bridges and guest network adapters…';
    area.innerHTML='<div role="status" class="report-pending"><progress aria-label="'+status+'"></progress><p>'+status+'</p>'+
      '<small>Read only · You can leave this page while the check runs.</small></div>';
    try{
      const result=await api(health?'simple/maintenance':'simple/topology',{});
      if(!current())return;
      if(result.server_id!==server)throw Error('Server selection changed. Check the selected server and refresh.');
      $('.report-stamp').textContent='Checked '+reportTime(result.checked_at);
      if(health)showHealth(area,result);
      else showNetworkMap(area,result);
    }catch(error){
      if(!current())return;
      area.innerHTML='<div class="report-empty" role="alert"><h2>Could not finish this check</h2><p>'+esc(error.message)+'</p>'+
        '<button type="button">Try again</button></div>';
      area.querySelector('button').onclick=read;
    }
  }
  read();
}
