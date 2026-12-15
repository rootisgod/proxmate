/* Network choices belong to a deployment, never to a portable pack. */
function bindLabNetwork(fields,pack,options,installs,previous,refresh){
  const area=fields.querySelector('.lab-network-choice');
  const roles=pack.machines.filter(m=>m.source.kind!=='existing');
  if(!roles.length||roles.some(m=>m.source.kind==='template'||m.settings?.purpose==='template')){
    area.remove();
    return ()=>null;
  }
  const supported=roles.every(m=>m.os==='windows'&&m.source.kind==='iso'||m.os==='ubuntu'&&m.source.kind==='cloud');
  const linux=roles.some(m=>m.os!=='windows');
  const choices=[['existing','Use existing network'],['dedicated','Use a dedicated bridge']];
  if(supported)choices.push(['isolated','Create an isolated network']);
  area.innerHTML='<summary><span class="bi bi-diagram-3" aria-hidden="true"></span> Lab network <small></small></summary>'+
    '<p>Applies to new machines only. Existing VMs keep their connections.</p>'+
    labSelect('lab_network', 'Connection',choices,previous?.mode||'existing')+
    '<div data-network-settings></div><div data-network-note role="status"></div>';
  const control=name=>area.querySelector('[name="'+name+'"]');
  const mode=control('lab_network'),box=area.querySelector('[data-network-settings]'),note=area.querySelector('[data-network-note]');
  const placement=m=>installs.values(pack.machines.indexOf(m));
  const nodes=()=>[...new Set(roles.map(m=>placement(m).node))];
  let suggestion,revision=0;
  function bridges(){
    const selected=nodes();
    const destinations=options.destinations.filter(d=>selected.includes(d.node));
    return (destinations[0]?.bridges||[]).filter(b=>destinations.every(d=>d.bridges.includes(b)));
  }
  function describe(){
    const current=mode.value;
    const fixed=current==='isolated'||!!control('lab_fixed')?.checked;
    const enabled=!!control('lab_internet')?.checked;
    const inputs=area.querySelector('[data-address-fields]');
    if(inputs)inputs.disabled=inputs.hidden=!fixed;
    const dns=control('lab_dns');
    if(dns){
      dns.disabled=dns.parentElement.hidden=current==='isolated'&&!enabled;
      dns.required=linux&&!dns.disabled;
    }
    const subnet=control('lab_subnet')?.value;
    area.querySelector('summary small').textContent=current==='existing'?'Existing · DHCP':
      current==='dedicated'?(control('lab_bridge')?.value||'Choose bridge')+(fixed?' · Fixed addresses':' · DHCP'):
      'Private · '+(subnet||'Choose subnet');
    if(current==='isolated'&&suggestion){
      note.innerHTML='<strong>One route needed</strong><p>On the Proxmate host ('+esc(suggestion.management)+
        ') or its router, route '+esc(subnet||'this subnet')+' via '+esc(suggestion.via)+
        '. Proxmate leaves your router untouched.</p><p>'+(enabled?
          'Outbound NAT allows internet access and may also reach your LAN. Check your firewall if you need a security boundary.':
          'No default gateway in the guests. They can reply to Proxmate and reach each other. Internet-dependent scripts will fail.')+'</p>';
    }
    refresh();
  }
  function render(saved){
    ++revision;
    const current=mode.value;
    const isolated=current==='isolated';
    suggestion=null;
    note.replaceChildren();
    const list=bridges();
    if(current==='existing'){
      box.innerHTML='<p>Use the bridge in each machine’s Location settings. Reserve the controller address on your DHCP server for long-lived domains.</p>';
    }else{
      const first=saved?.first||saved?.addresses&&Object.values(saved.addresses).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}))[0];
      box.innerHTML=(isolated?
        '<p>For one Proxmox node, standalone or in a single-member cluster. Creates a private switch with no physical uplink. Requires verified SSH and the SDN lock API.</p>'+
        wc('lab_internet','Allow outbound access through the node (SNAT)',saved?.internet??linux):
        labSelect('lab_bridge','Bridge for all new machines',[['','Choose a bridge'],...list.map(b=>[b,b])],saved?.bridge||'')+
        '<p>Choose a bridge you have already set up. Proxmate must be able to reach it.</p>'+
        (supported?wc('lab_fixed','Give machines fixed addresses',!!saved?.subnet):'<p>This installer needs DHCP.</p>'))+
        (supported?'<fieldset data-address-fields><legend>IPv4 addresses</legend><div class="form-grid">'+
          wf('lab_subnet','Private subnet (CIDR)',saved?.subnet||'','text','required placeholder="10.77.40.0/24"')+
          wf('lab_first','First guest (optional)',first||'','text','placeholder="Defaults to .10 on a /24"')+
          (isolated?'':wf('lab_gateway','Gateway',saved?.gateway||'','text','required placeholder="10.77.40.1"'))+
          wf('lab_dns',linux?'DNS server':'Initial DNS (optional)',saved?.dns||'','text','placeholder="IPv4 address"')+
          '</div><p>Addresses are consecutive, starting with domain controllers. Keep this range outside DHCP pools.</p></fieldset>':'');
    }
    for(const select of fields.querySelectorAll('.lab-placement [name=bridge]')){
      select.disabled=current!=='existing';
      select.closest('label').hidden=select.disabled;
      const cidr=select.closest('.lab-placement').querySelector('[name=management_cidr]');
      if(cidr)cidr.disabled=cidr.closest('label').hidden=isolated;
      select.closest('.lab-location').dispatchEvent(new Event('change'));
    }
    area.dataset.mode=current;
    describe();
    if(isolated)suggest();
  }
  async function suggest(){
    const id=++revision,selected=nodes();
    suggestion=null;
    if(selected.length!==1){
      note.textContent='Select the same node for all new machines.';
      return;
    }
    note.textContent='Checking the node and looking for a free private subnet…';
    try{
      const result=await api('simple/labs/network',{node:selected[0]});
      if(id!==revision||!labActive(area))return;
      if(result.server_id!==serverInfo.id||result.node!==selected[0])throw Error('Server changed. Reopen the lab.');
      suggestion=result;
      if(!control('lab_subnet').value)control('lab_subnet').value=result.subnet;
      describe();
    }catch(error){
      if(id!==revision||!labActive(area))return;
      note.textContent=error.message+' ';
      note.append(buildButton('Check again',suggest));
      note.append(buildButton('Choose an existing bridge',()=>{mode.value='dedicated';render()}));
    }
  }
  mode.onchange=()=>render();
  box.oninput=box.onchange=describe;
  fields.addEventListener('change',event=>{
    if((event.target.name==='node'||event.target.id==='lab-share-install')&&mode.value!=='existing')render(value(false));
  });
  function value(strict=true){
    if(mode.value==='existing')return null;
    const isolated=mode.value==='isolated',result={mode:mode.value};
    if(isolated){
      if(strict&&(!suggestion||suggestion.node!==nodes()[0]||nodes().length!==1)){
        area.open=true;
        throw Error('Check the private network before reviewing the lab.');
      }
      result.management=suggestion?.management;
      result.internet=control('lab_internet').checked;
    }else result.bridge=control('lab_bridge').value;
    if(isolated||control('lab_fixed')?.checked){
      result.subnet=control('lab_subnet').value.trim();
      if(control('lab_first').value.trim())result.first=control('lab_first').value.trim();
      if(!isolated)result.gateway=control('lab_gateway').value.trim();
      if(!control('lab_dns').disabled)result.dns=control('lab_dns').value.trim();
    }
    return result;
  }
  render(previous);
  area.open=!!previous;
  return value;
}

function labNetworkRemains(run){
  return run.network?.mode==='isolated'&&run.network_status==='succeeded'&&!run.network.removed_at;
}

function labNetworkSummary(network,machines=[]){
  if(!network)return '';
  const isolated=network.mode==='isolated';
  const names=new Map(machines.map(m=>[m.key,m.name||m.plan?.machines?.[0]?.name]));
  const addresses=Object.entries(network.addresses||{})
    .sort((a,b)=>a[1].localeCompare(b[1],undefined,{numeric:true}))
    .map(([role,ip])=>'<li>'+esc(names.get(role)||role)+' · <strong>'+esc(ip)+'</strong></li>').join('');
  return '<div class="lab-network-summary"><h3>'+(isolated?'Private network':'Dedicated bridge')+' · '+esc(network.bridge)+'</h3>'+
    (addresses?'<p>'+esc(network.subnet)+' · Gateway '+esc(network.gateway)+(network.dns?' · DNS '+esc(network.dns):'')+'</p>'+
      '<ul>'+addresses+'</ul>':'<p>Addresses supplied by DHCP.</p>')+
    (isolated?'<p>'+esc(network.node)+' · Simple zone '+esc(network.zone)+' · '+
      (network.internet?'Outbound NAT, including reachable LANs':'No default route')+'</p>'+
      '<p>'+(network.removed_at?'Remove the route for ':'Route ')+esc(network.subnet)+' via '+esc(network.via)+
      ' from Proxmate ('+esc(network.management)+').</p>':'')+'</div>';
}

function drawDeploymentNetwork(panel,run){
  const area=panel.querySelector('.lab-deployed-network'),network=run.network;
  const expanded=area.querySelector('details')?.open;
  area.replaceChildren();
  if(!network)return;
  const status=run.network_cleanup_status||run.network_status,job=run.network_cleanup||run.network_job;
  const uncertain=['failed','interrupted'].includes(status);
  const ready=labNetworkRemains(run)&&!['queued','running','waiting'].includes(status)&&
    !['queued','running','waiting'].includes(run.status)&&!run.machines.some(r=>r.owned&&!run.removed?.includes(r.key));
  area.innerHTML='<details'+(expanded||uncertain||ready||network.removed_at?' open':'')+'><summary>Network · '+esc(network.bridge)+
    (network.removed_at?' · Removed':status?' · '+esc(status):'')+'</summary>'+labNetworkSummary(network,run.machines)+
    (uncertain?'<p>Check the network log and the node’s current SDN configuration before trying again. The last change may already have been applied.</p>':'')+
    (job?'<button type="button" data-log="'+esc(job)+'">Network log</button>':'')+
    (ready?' <button type="button" data-remove-network>Remove empty network…</button>':'')+'</details>';
  if(ready)area.querySelector('[data-remove-network]').onclick=()=>removeLabNetwork(run);
}

async function removeLabNetwork(run){
  const back=()=>openLabRun(run.id),path='simple/labs/runs/'+encodeURIComponent(run.id)+'/network/';
  const loading=labStep('Remove private network','<p>Checking the zone and attached machines…</p>','Back to lab','',back);
  try{
    const plan=await api(path+'plan',{});
    if(!labActive(loading))return;
    if(plan.server_id!==serverInfo.id||plan.run_id!==run.id||plan.confirmation!==run.network.bridge||
       plan.network.alias!==run.network.alias)throw Error('Review the current lab network again.');
    const fields=labStep('Remove private network',labNetworkSummary(plan.network,run.machines)+
      '<p>Delete this empty subnet, virtual switch and zone, then reload networking on the node. Remove your route separately.</p>'+
      wf('confirmation','Type <strong>'+esc(plan.confirmation)+'</strong> to confirm','','text','required autocomplete="off"')+
      '<button type="button" data-back-network>Back to lab</button>','Remove network','Queuing network removal…',async area=>{
        const confirmation=area.querySelector('[name=confirmation]').value;
        if(confirmation!==plan.confirmation||plan.server_id!==serverInfo.id)throw Error('Check the network name and server.');
        await api(path+'run',{plan_id:plan.id,confirmed:true,confirmation});
        if(labActive(area))await back();
      });
    fields.querySelector('[data-back-network]').onclick=back;
  }catch(error){
    if(labActive(loading)){loading.replaceChildren();$('#lab-error').textContent=error.message}
  }
}
