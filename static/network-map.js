// Route links always open a fresh machine read on the server that produced the report.
function reportMachineUrl(vm,server,section){
  return machineRoute({target:{node:vm.node,vmid:vm.vmid},server,section});
}

function reportSelect(key,label,all,choices){
  const options=choices.map(([value,name])=>'<option value="'+esc(value)+'">'+esc(name)+'</option>').join('');
  return '<label>'+esc(label)+'<select data-filter="'+key+'"><option value="">'+esc(all)+'</option>'+options+'</select></label>';
}

function reportSearch(placeholder){
  return '<label class="report-search">Search<input type="search" data-filter="search" placeholder="'+esc(placeholder)+'" autocomplete="off"></label>';
}

function reportFilter(area,key){
  return area.querySelector('[data-filter="'+key+'"]').value.trim();
}

function mapVlan(port){
  const tag=port.vlan?'VLAN '+port.vlan:'Untagged';
  return port.trunks?tag+' · Trunk '+port.trunks:tag;
}

function mapPortCard(entry,server){
  const {vm,port}=entry;
  const active=vm.status==='running'&&port?.connected;
  const state=!port?'No adapter':!port.connected?'Link down':vm.status==='running'?'Running':vm.status==='stopped'?'Stopped':'Unknown';
  const icon=vm.platform==='windows'?'windows':vm.platform==='linux'?'terminal':'pc-display';
  const noAddress=vm.config_status!=='checked'?'Configuration unavailable':
    port&&!port.connected?'Disconnected':vm.agent==='disabled'?'Agent disabled':vm.agent==='unavailable'?'Agent unavailable':
    vm.agent==='stopped'?'VM is off':'No reported IP';
  const ips=port?.addresses||[];
  const secondary=[port?.slot,port?.mac].filter(Boolean).join(' · ');
  const conflict=!!port?.conflicts.length;
  return '<a class="net-guest'+(conflict?' has-conflict':'')+'" href="'+esc(reportMachineUrl(vm,server,'network'))+'">'+
    '<span class="net-guest-name"><span class="bi bi-'+icon+'" aria-hidden="true"></span><strong>'+esc(vm.name)+'</strong>'+
    '<small>VM '+esc(vm.vmid)+'</small></span>'+
    (ips.length?ips.map(ip=>'<code>'+esc(ip)+'</code>').join(''):'<span class="net-no-ip">'+noAddress+'</span>')+
    (secondary?'<small class="net-mac">'+esc(secondary)+'</small>':'')+
    (vm.other_addresses.length&&(!port||vm.networks.length===1)?'<small>Unmatched · '+esc(vm.other_addresses.join(', '))+'</small>':'')+
    '<span class="net-state '+(active?'active':'')+'">'+state+(conflict?'<b>Conflict</b>':'')+'</span></a>';
}

function mapGroup(group,server){
  const {bridge,segments}=group;
  const known=bridge.bridge&&bridge.active!=null;
  const meta=[...bridge.addresses,known?(bridge.active?'Active':'Bridge down'):'',
    bridge.vlan_aware?'VLAN aware':''].filter(Boolean);
  const segmentRows=[...segments.entries()].sort(([a],[b])=>inventoryNames.compare(a,b)).map(([label,rows])=>
    '<div class="net-segment"><div class="net-vlan">'+esc(label)+'<small>'+rows.length+'</small></div>'+
      '<div class="net-branch">'+rows.map(entry=>mapPortCard(entry,server)).join('')+'</div></div>').join('');
  return '<section class="net-group"><header><span class="bi bi-hdd-network" aria-hidden="true"></span>'+
    '<div><h2>'+esc(bridge.bridge||'No bridge')+'</h2><p>'+esc(bridge.node)+(meta.length?' · '+esc(meta.join(' · ')):'')+'</p></div>'+
    '<small>'+group.count+' adapter'+(group.count===1?'':'s')+'</small></header>'+
    (segmentRows||'<p class="net-empty">No VM adapters on this bridge.</p>')+'</section>';
}

function showNetworkMap(area,report){
  const entries=report.machines.flatMap(vm=>vm.networks.length?vm.networks.map(port=>({vm,port})):[{vm,port:null}]);
  const bridges=new Set(report.bridges.map(b=>b.bridge));
  const vlans=new Set();
  for(const {port} of entries){
    if(port?.bridge)bridges.add(port.bridge);
    if(port)vlans.add(mapVlan(port));
  }
  const choices=list=>[...list].sort(inventoryNames.compare).map(n=>[n,n]);
  const count=report.conflicts.length;
  const unknown=report.machines.filter(m=>m.config_status!=='checked').length;
  const title=count?count+' possible conflict'+(count===1?'':'s'):'No conflicts in reported addresses';
  const alerts=report.conflicts.map(c=>{
    const peers=c.peers.map(p=>p.name+(p.vmid?' (VM '+p.vmid+')':'')).join(' and ');
    return '<li><strong>'+esc(c.kind.toUpperCase()+' '+c.value)+'</strong> · '+esc(c.node+' / '+c.bridge+' / '+mapVlan(c))+
      '<small>'+esc(peers)+'</small></li>';
  }).join('');
  area.innerHTML='<div class="report-overview">'+
    '<div class="net-counts"><span><strong>'+report.machines.length+'</strong> VMs</span><span><strong>'+report.bridges.length+
    '</strong> bridges</span><span><strong>'+report.nodes.length+'</strong> node'+(report.nodes.length===1?'':'s')+'</span></div>'+
    (count?'<button type="button" class="net-conflicts" aria-pressed="false" data-focus-conflicts>'+title+'</button>':
      '<span class="net-status">'+title+'</span>')+'</div>'+
    (alerts?'<details class="net-alerts"><summary>Review conflicting addresses</summary><ul>'+alerts+'</ul></details>':'')+
    (unknown||report.warnings.length?'<div class="report-warning">'+(unknown?unknown+' VM configurations unavailable. ':'')+
      report.warnings.map(w=>esc(w.node+' · '+w.detail)).join(' ')+'</div>':'')+
    '<div class="report-filters">'+reportSearch('VM, IP, MAC or tag')+reportSelect('node','Node','All nodes',choices(report.nodes))+
    reportSelect('bridge','Bridge','All bridges',choices(bridges))+reportSelect('vlan','VLAN','All VLANs',choices(vlans))+'</div>'+
    '<div class="report-result-count" role="status"></div><div class="net-groups"></div>'+
    '<p class="report-note">Only QEMU VMs are shown. IPs come from the guest agent and match an adapter by MAC address. '+
    'Conflicts are checked within a node, bridge and VLAN. Unreported addresses, disconnected links and IPs on trunks are excluded.</p>';
  const conflict=area.querySelector('[data-focus-conflicts]');
  function draw(){
    const q=reportFilter(area,'search').toLowerCase(),node=reportFilter(area,'node'),
      bridge=reportFilter(area,'bridge'),vlan=reportFilter(area,'vlan');
    const onlyConflicts=conflict?.getAttribute('aria-pressed')==='true';
    const groups=new Map(),shown=new Map();
    function group(b){
      const key=JSON.stringify([b.node,b.bridge]);
      if(!groups.has(key))groups.set(key,{bridge:b,segments:new Map(),count:0});
      return groups.get(key);
    }
    for(const b of report.bridges){
      if((!node||node===b.node)&&(!bridge||bridge===b.bridge))group(b);
    }
    for(const entry of entries){
      const {vm,port}=entry;
      if(node&&node!==vm.node||bridge&&bridge!==port?.bridge||vlan&&(!port||vlan!==mapVlan(port))||
          onlyConflicts&&!port?.conflicts.length)continue;
      const haystack=[vm.name,vm.node,vm.vmid,...vm.tags,...vm.other_addresses,port?.bridge,port?.mac,port?.slot,...port?.addresses||[]];
      if(q&&!haystack.join(' ').toLowerCase().includes(q))continue;
      const segment=port?mapVlan(port):vm.config_status==='checked'?'No adapter':'Unavailable';
      const g=group({node:vm.node,bridge:port?.bridge||'',addresses:[]});
      if(!g.segments.has(segment))g.segments.set(segment,[]);
      g.segments.get(segment).push(entry);
      if(port)g.count++;
      shown.set(machineKey(vm),vm);
    }
    const rows=[...groups.values()].filter(g=>g.segments.size||(!q&&!vlan&&!onlyConflicts))
      .sort((a,b)=>inventoryNames.compare(a.bridge.node,b.bridge.node)||inventoryNames.compare(a.bridge.bridge,b.bridge.bridge));
    area.querySelector('.report-result-count').innerHTML=shown.size+' of '+report.machines.length+' VMs · Choose a machine to open Network'+
      (rows.length&&(q||node||bridge||vlan||onlyConflicts)?'<button type="button" data-report-clear>Clear filters</button>':'');
    const extra=[...shown.values()].filter(vm=>vm.networks.length>1&&vm.other_addresses.length);
    area.querySelector('.net-groups').innerHTML=rows.map(g=>mapGroup(g,report.server_id)).join('')+
      (extra.length?'<aside class="report-note"><strong>Addresses without a matching adapter</strong>'+
        extra.map(vm=>'<p>'+esc(vm.name+' · '+vm.other_addresses.join(', '))+'</p>').join('')+'</aside>':'')+
      (!rows.length?reportEmpty('No matching VMs or bridges',!!(q||node||bridge||vlan||onlyConflicts)):'');
  }
  if(conflict)conflict.onclick=()=>{
    const active=conflict.getAttribute('aria-pressed')!=='true';
    conflict.setAttribute('aria-pressed',String(active));
    conflict.textContent=active?'Show all connections':title;
    area.querySelector('.net-alerts').open=active;
    draw();
  };
  bindReportFilters(area,draw,()=>{if(conflict){conflict.setAttribute('aria-pressed','false');conflict.textContent=title}});
}
