let machinePage=null;

function browserLink(kind,target,server,style) {
  const link=document.createElement('a');
  link.href='/static/remote.html#'+new URLSearchParams({server,node:target.node,vmid:target.vmid,identity:target.identity,kind});
  link.target='_blank';
  link.rel='noopener noreferrer';
  link.className=style;
  link.textContent=kind==='rdp'?'Open desktop in browser ↗':'Open SSH terminal ↗';
  return link;
}

function guestConsole(target,name){
  const url=new URL(serverInfo.url);
  url.search=new URLSearchParams({console:'kvm',novnc:'1',node:target.node,vmid:String(target.vmid),vmname:name});
  return url.href;
}

function vmConsoleLink(target,server,watch=false){
  const link=document.createElement('a');
  const params=new URLSearchParams({server,...target});
  if(watch)params.set('watch','1');
  link.href='/static/console.html#'+params;
  link.target='_blank';
  link.rel='noopener noreferrer';
  link.textContent=watch?'Watch installation ↗':'Open console in browser ↗';
  return link;
}

async function connectOptions(guest){
  const menu=$('#connect-menu'),status=$('#connect-status'),options=$('#connect-options');
  const server=serverInfo.id,name=machineName(guest),target={node:guest.node,vmid:guest.vmid};
  const consoleLink=document.createElement('a');
  consoleLink.textContent='Open Proxmox console ↗';
  consoleLink.href=guestConsole(target,name);
  consoleLink.target='_blank';
  consoleLink.rel='noopener noreferrer';
  options.replaceChildren(consoleLink);
  $('#connect-title').textContent='Connect to '+name;
  status.textContent='Checking guest access…';
  menu.showModal();
  const current=()=>menu.open&&consoleLink.isConnected&&server===serverInfo?.id;
  try{
    const info=await api('simple/machine',target);
    if(!current())return;
    if(info.name&&info.name!==name)throw Error('The machine name changed. Refresh Inventory.');
    if(!info.identity||info.status!=='running')
      throw Error('Start the VM and check its identity before connecting.');
    target.identity=info.identity;
    options.prepend(vmConsoleLink(target,server));
    if(!info.addresses.length)throw Error('No IP reported. Use the VM console during startup or when the guest network is down.');
    const remote=await api('simple/machine/remote-access',target);
    if(!current())return;
    if(!remote.kind)throw Error('The guest is not reporting an available desktop or terminal. Try its console.');
    status.textContent=[remote.kind.toUpperCase(),remote.host,'Port '+remote.port].join(' · ');
    const native=remoteButton(remote.kind,target,server,name);
    if(remote.kind==='rdp')native.textContent='Download RDP file';
    options.prepend(browserLink(remote.kind,target,server,'primary'),native);
  }catch(error){
    if(current())status.textContent=error.message;
  }
}

function machineRemote(kind,target,server,name){
  const native=remoteButton(kind,target,server,name);
  if(kind==='rdp')native.textContent='Download RDP file';
  $('#machine-remote').replaceChildren(browserLink(kind,target,server,'button-link'),native);
}

function remoteButton(kind,target,server,name,context='') {
  const button=document.createElement('button');
  button.type='button';
  button.textContent=(kind==='rdp'?'Open desktop':'Copy SSH command')+(context?' · '+context:'');
  const notify=(message,options)=>{
    if(button.closest('#connect-menu[open]'))$('#connect-status').textContent=message;
    else showToast(message,options);
  };
  button.onclick=async()=>{
    if(server!==serverInfo?.id)return;
    if(button.disabled)return;
    setButtonBusy(button,true);
    try{
      const remote=await api('simple/machine/remote-access',target);
      if(!button.isConnected || server!==serverInfo?.id)return;
      if(remote.kind!==kind)throw Error('Remote access changed. Open the machine to check its connection.');
      if(kind==='rdp'){
        const host=remote.host.includes(':')?'['+remote.host+']':remote.host;
        const file=new Blob(['full address:s:'+host+':'+remote.port+'\r\nauthentication level:i:2\r\nprompt for credentials:i:1\r\n'],{type:'application/rdp'});
        const link=document.createElement('a');link.href=URL.createObjectURL(file);
        link.download=(name||'VM-'+target.vmid).replace(/[^\w.-]/g,'_')+'.rdp';link.click();
        setTimeout(()=>URL.revokeObjectURL(link.href),1000);
        notify('Open the downloaded .rdp file in your Remote Desktop client.');
      }else{
        try{await navigator.clipboard.writeText(remote.command);notify('SSH command copied.')}
        catch{
          let field=button.nextElementSibling;
          if(!field?.matches('[data-ssh-command]')){
            field=document.createElement('input');field.readOnly=true;field.dataset.sshCommand='';
            field.setAttribute('aria-label','SSH command to copy');button.after(field);
          }
          field.value=remote.command;field.focus();field.select();
          notify('SSH command selected. Use your browser’s Copy command.');
        }
      }
    }catch(err){notify(err.message,{kind:'failure'})}
    finally{setButtonBusy(button,false)}
  };
  return button;
}

function currentMachine(page){
  return view==='machine'&&machinePage===page&&serverInfo?.id===page.server;
}

function jobConnectionActions(job,log){
  log.parentElement.querySelector('.job-connection-actions')?.remove();
  const recovery=job.connection_recovery;
  if(!recovery||!serverInfo?.connected||recovery.server_id!==serverInfo.id)return;
  const actions=document.createElement('div');
  actions.className='row-actions job-connection-actions';
  for(const {node,vmid,reviewed_identity} of recovery.targets){
    const button=document.createElement('button');
    button.type='button';button.className='primary';
    button.textContent='Refresh connection for '+node+':'+vmid;
    button.onclick=()=>{
      if(!serverInfo?.connected||serverInfo.id!==recovery.server_id)return;
      $('#editor').close();
      openMachine({node,vmid},true,{refreshConnection:true,reviewedIdentity:reviewed_identity});
    };
    actions.append(button);
  }
  log.before(actions);
}

async function openMachine(target, push=false, {refreshConnection=false,reviewedIdentity,expectedIdentity,section}={}){
  const keep=!push&&!refreshConnection&&machinePage&&machineKey(machinePage.target)===machineKey(target);
  const page={target,server:serverInfo.id,reviewedIdentity,section:section||(keep&&machinePage.section)||'overview'};
  if(push)history.pushState({},'',machineRoute(page));
  machinePage=page;view='machine';renderMachine();
  try{
    const data=await api('simple/machine',reviewedIdentity?{...target,reviewed_identity:reviewedIdentity}:target);
    if(!currentMachine(page))return;
    if(expectedIdentity&&expectedIdentity!==data.identity)throw Error('The VM changed. Reopen it from Inventory.');
    page.data=data;renderMachine();
    if(refreshConnection&&$('#machine-connect'))connectMachine(page);
    try{
      const result=await api('simple/machine/backup',{...target,identity:data.identity});
      page.archives=result.archives||(result.latest?[result.latest]:[]);
      page.backupGap=backupGap(result.coverage);
      const visible=result.latest?new Date(result.latest.ctime*1000).toLocaleString()+' · '+result.latest.volid:
        page.backupGap?'Backup unknown':'No backup found';
      page.backup=visible+(page.backupGap?' · '+page.backupGap:'');
    }catch{page.backup='Backup storage unavailable'}
    if(currentMachine(page)&&$('#machine-backup')){
      $('#machine-backup').textContent=page.backup;
      if(page.section==='backups')drawMachineBackups(page);
    }
  }catch(err){
    if(currentMachine(page)){page.error=err.message;renderMachine()}
  }
}

function discoverMachineRemote(page){
  const data=page.data;
  if(page.remoteChecked||data.status!=='running'||!data.identity||!data.addresses?.length)return;
  page.remoteChecked=true;
  const target={...page.target,identity:data.identity};
  api('simple/machine/remote-access',target).then(remote=>{
    if(currentMachine(page)&&remote.kind){
      page.remoteKind=remote.kind;
      machineRemote(remote.kind,target,page.server,data.name);
    }
  }).catch(()=>{}); // Keep the console available even when discovery fails.
}

function restoreMachineLocation(){
  const parts=location.hash.split('/');
  if(parts[0]!=='#machine'||!serverInfo?.connected||parts[1]!==serverInfo.id||![4,5].includes(parts.length)||!/^\d+$/.test(parts[3]))return false;
  const target={node:parts[2],vmid:Number(parts[3])};
  const section=machineTabs.some(t=>t[0]===parts[4])?parts[4]:'overview';
  if(!machinePage||!currentMachine(machinePage)||machineKey(machinePage.target)!==machineKey(target))openMachine(target,false,{section});
  else if(machinePage.section!==section)selectMachineTab(machinePage,section,false);
  return true;
}

window.addEventListener('hashchange',()=>{
  if(!restoreMachineLocation()&&view==='machine'){view='machines';machinePage=null;render()}
});

function renderMachineTimer(page,timer){
  if(!currentMachine(page))return;
  const host=$('#machine-expiry');
  page.data.temporary_timer=timer.enabled?timer:null;
  if(!timer.enabled)return host.remove();
  host.innerHTML=timerRow(timer);
  bindLifetimeControls(host,[timer],updated=>renderMachineTimer(page,updated));
}

function renderMachine(){
  const page=machinePage;
  if(!page||page.server!==serverInfo?.id){view='machines';render();return}
  workspaceLocation('machine');
  if(page.section==='troubleshoot'&&page.checksPanel?.isConnected)return;
  const back='<button class="machine-back" data-view="machines">← Inventory</button>';
  const d=page.data;
  if(!d){
    $('#content').innerHTML=back+(page.error?'<p role="status">'+esc(page.error)+'</p>':'<p role="status" class="loading-status">Reading machine details…</p>');
    return;
  }
  const guestName=d.name||'VM '+d.vmid;
  const url=guestConsole(d,guestName);
  const display=d.status==='running'&&d.identity?vmConsoleLink({node:d.node,vmid:d.vmid,identity:d.identity},page.server):null;
  if(display)display.className='button-link';
  const connection=d.connection;
  const savedIP=connection.host&&(/^\d+(\.\d+){3}$/.test(connection.host)||connection.host.includes(':'));
  const addressChanged=savedIP&&d.addresses.length>0&&!d.addresses.some(a=>a.host===connection.host);
  const connectable=d.status==='running'&&Boolean(d.identity)&&d.addresses.length>0;
  const os=d.os||(d.platform==='windows'?'Windows':d.platform==='linux'?'Linux':'Unknown');
  const guidance=d.status!=='running'?'Start the machine to discover its guest network and test a login.':
    !d.identity?'A stable VM identity is required to verify a login. Check the VM configuration in Proxmox.':
    !d.addresses.length?'Enable the QEMU Guest Agent in Proxmox and start its service inside the guest, then refresh.':
    addressChanged?'The guest agent reports a different address. Test the current address to update the saved connection.':
    d.verified_at?'Last verified '+new Date(d.verified_at*1000).toLocaleString():
    connection.host?'A connection is saved. Test its login to verify remote access.':
    'Test a guest login to run software on this machine.';
  const rows=d.jobs.map(j=>`<li><button data-log="${esc(j.id)}"><span>${esc(j.operation)}</span><span class="pill ${esc(j.status)}">${esc(j.status)}</span></button></li>`).join('');
  const hosts=d.addresses.map(i=>`<li><span>${esc(i.host)} <small>${esc(i.interface)}</small></span><button data-copy-ip="${esc(i.host)}" aria-label="Copy ${esc(i.host)}">Copy IP</button></li>`).join('');
  $('#content').innerHTML=back+title(esc(guestName),esc(d.node)+' · VM '+esc(d.vmid),
    `<div class="row-actions machine-controls"><span id="machine-custom">${guestShortcuts(d)}</span><span id="machine-remote"></span>${display?.outerHTML||''}${d.status==='running'?vmButton('Restart','restart'):''}${powerButton(d)}</div>`)+
    machineSummary(page,os)+
    (d.temporary_timer?'<section class="panel" id="machine-expiry"></section>':'')+
    `<div id="vm-overview">
    <div class="machine-panels"><section class="panel machine-card"><h2>Guest connection</h2><p>${esc(guidance)}</p>${connection.host?`<p>${esc(connection.platform==='windows'?'HTTPS WinRM':'SSH')} · ${esc(connection.host)} · port ${esc(connection.port)}</p>`:''}
    <div class="row-actions">${connectable?`<button id="machine-connect" class="${d.verified_at&&!addressChanged?'':'primary'}">${addressChanged?'Verify new address':d.verified_at?'Retest login':connection.host?'Verify login':'Connect this machine'}</button>`:''}
    ${d.status==='running'?`<button data-simple="apply" data-id="${esc(d.vmid)}" class="${d.verified_at&&!addressChanged?'primary':''}">Run script</button>`:''}
    <button type="button" id="machine-updates">Guest updates</button>
    ${d.platform==='windows'&&d.identity?'<button id="machine-winrm">Check WinRM setup</button>':''}
    ${mgButton('Manual settings','connection',d.vmid)}</div></section>
    <section class="panel machine-card"><h2>Network</h2>${hosts?`<ul class="address-list">${hosts}</ul>`:'<p>No guest addresses reported.</p>'}<div class="row-actions"><button type="button" id="refresh-machine-network">Refresh connection</button><a class="console-link" target="_blank" rel="noopener noreferrer" href="${esc(url)}">Proxmox console ↗</a></div></section></div>
    ${d.hardware?'<section class="panel machine-card vm-backup-bar"><div><h2>Notes</h2><p class="vm-notes">'+esc(d.hardware.description||'No notes yet.')+'</p></div>'+vmButton(d.hardware.description?'Edit notes':'Add notes','settings')+'</section>':''}
    <section class="panel machine-card vm-backup-bar"><div><h2>Latest visible backup for VM ${esc(d.vmid)}</h2><p id="machine-backup">${esc(page.backup||'Checking backup storage…')}</p></div>${vmButton('Back up now','backup')}</section>
    <section class="recent-jobs"><h2>Recent jobs for VM ${esc(d.vmid)}</h2>${rows?`<ul>${rows}</ul>`:'<p>No matching jobs in the last 100 operations.</p>'}</section></div><div id="vm-section" hidden></div>`;
  selectMachineTab(page,page.section,false);
  if(d.temporary_timer)renderMachineTimer(page,d.temporary_timer);
  if(page.remoteKind)machineRemote(page.remoteKind,{...page.target,identity:d.identity},page.server,d.name);
  if($('#machine-winrm'))$('#machine-winrm').onclick=()=>openWinRMSetup(page);
  if($('#machine-connect'))$('#machine-connect').onclick=()=>connectMachine(page);
  $('#machine-updates').onclick=()=>openGuestUpdates(d);
  $('#refresh-machine-network').onclick=()=>openMachine(page.target,false,{refreshConnection:true});
}

function connectMachine(page){
  const d=page.data, previous=d.connection;
  const hosts=d.addresses.map(i=>[i.host,i.host+(i.interface?' · '+i.interface:'')]);
  const ipv4=hosts.filter(([host])=>!host.includes(':'));
  const preferred=hosts.some(([host])=>host===previous.host)?previous.host:
    hosts.length===1?hosts[0][0]:ipv4.length===1?ipv4[0][0]:'';
  if(!preferred)hosts.unshift(['','Choose a guest address']);
  const platformField=d.platform?'':mgSelect('platform','Operating system',[['','Choose the guest OS'],['windows','Windows'],['linux','Linux']],previous.platform||'');
  const savedAddress=previous.host?'<p>Saved address <strong>'+esc(previous.host)+'</strong></p>':'';
  mgDialog('Connect '+(d.name||'VM '+d.vmid),savedAddress+'<div class="form-grid">'+platformField+mgSelect('host','Current guest address',hosts,preferred)+
    '<div class="wide" id="machine-login"></div></div>',async values=>{
      if(!currentMachine(page))throw Error('Machine selection changed. Reopen the connection.');
      const platform=d.platform||values.platform;
      if(!platform||!values.host)throw Error('Choose the operating system and guest address.');
      const body={...page.target,identity:d.identity,connection_revision:previous.updated??null,platform,host:values.host};
      if(values.credential_id)body.credential_id=values.credential_id;
      else body.credential={username:values.username,password:values.password,private_key:values.private_key};
      $('#manage-submit').textContent='Testing login…';
      try{await api('simple/machine/connect',body)}
      finally{if(currentMachine(page))$('#manage-submit').textContent='Test and save'}
      if(currentMachine(page)){
        $('#manage-dialog').close();mg=null;
        notice('Connection to '+(d.name||'VM '+d.vmid)+' verified and saved at '+values.host+'.'+(page.reviewedIdentity?' You can now run the script again.':''));
        await openMachine(page.target);
      }
    },'Test and save');
  function loginFields(){
    const platform=d.platform||$('#manage-form').elements.platform.value;
    const list=d.logins.filter(c=>c.platform===platform).map(c=>[c.id,c.name]);
    const suggested='suggested_credential_id' in d?d.suggested_credential_id:previous.credential_id;
    $('#machine-login').innerHTML=platform?(mgSelect('credential_id','Guest login',list.concat([['','Enter a new login']]),suggested||'')+
      '<div class="form-grid" id="new-machine-login">'+wf('username','Username',platform==='windows'?'Administrator':'','text','required autocomplete="off"')+
      wf('password','Password','','password','autocomplete="new-password"')+
      (platform==='linux'?mgArea('private_key','SSH private key (if using a key)'):'')+'</div>'):'';
    const chooser=$('#manage-form').elements.credential_id;
    if(chooser){
      const toggle=()=>{
        const fields=$('#new-machine-login');fields.hidden=Boolean(chooser.value);
        fields.querySelectorAll('input,textarea').forEach(el=>el.disabled=fields.hidden);
      };chooser.onchange=toggle;toggle();
    }
  }
  if(!d.platform)$('#manage-form').elements.platform.onchange=loginFields;
  loginFields();
}

document.addEventListener('click',async e=>{
  const b=e.target.closest('button');
  if(!b)return;
  if(b.dataset.remote){
    const guest=mgGuests().find(r=>machineKey(r)===b.dataset.remote);
    if(guest)await connectOptions(guest);
  }
  if(b.dataset.machine||b.dataset.refreshConnection){
    const guest=mgGuests().find(r=>machineKey(r)===(b.dataset.machine||b.dataset.refreshConnection));
    if(guest)await openMachine({node:guest.node,vmid:guest.vmid},true,{refreshConnection:!!b.dataset.refreshConnection,section:b.dataset.section});
  }
  if(b.dataset.restartVm){
    b.closest('details').open=false;
    const guest=mgGuests().find(r=>machineKey(r)===b.dataset.restartVm);
    if(guest)await openPowerRun('restart',[guest]).catch(e=>notice(e.message));
  }
  if(b.dataset.copyIp){
    try{await navigator.clipboard.writeText(b.dataset.copyIp);notice('Copied '+b.dataset.copyIp)}
    catch{
      const range=document.createRange();range.selectNodeContents(b.previousElementSibling.firstChild);
      const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
      notice('Address selected. Use your browser’s Copy command.');
    }
  }
});
