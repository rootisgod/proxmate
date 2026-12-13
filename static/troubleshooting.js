/* Recheck on demand. A late response must belong to this machine and this visit to the tab. */
async function troubleshootMachine(page, checkAccess=false) {
  const host=$('#vm-section'), vm=page.data;
  if(!vm.identity){
    host.innerHTML=vmPanel('Machine checks','tools','',
      '<p>There is no stable machine identity. Check the SMBIOS UUID in Proxmox, then refresh.</p>');
    return;
  }
  const panel=document.createElement('div');
  page.checksPanel=panel;
  host.replaceChildren(panel);
  panel.innerHTML='<p class="loading-status" role="status">'+(checkAccess?'Checking the guest service from Proxmate…':'Checking this machine…')+'</p>';
  const active=()=>currentMachine(page)&&page.section==='troubleshoot'&&panel.isConnected;
  const retry='<button type="button" data-check-again><i class="bi bi-arrow-clockwise" aria-hidden="true"></i> Check again</button>';
  let report;
  try{
    report=await api('simple/machine/troubleshoot',{...page.target,identity:vm.identity,check_access:checkAccess});
  }catch(error){
    if(!active())return;
    panel.innerHTML=vmPanel('Machine checks','tools',retry,'<p role="alert">'+esc(error.message)+'</p>');
    panel.querySelector('[data-check-again]').onclick=()=>openMachine(page.target,false,{section:'troubleshoot'});
    return;
  }
  if(!active())return;
  const priority={attention:0,unknown:1,info:2,ok:3};
  const rows=report.checks.slice().sort((a,b)=>priority[a.status]-priority[b.status]);
  const failures=rows.filter(c=>c.status==='attention').length, incomplete=rows.filter(c=>c.status==='unknown').length;
  const headline=failures?failures+(failures===1?' issue to check':' issues to check'):
    incomplete?'Some checks are incomplete':'No problems found in these checks';
  const action=kind=>{
    if(kind==='console'&&vm.status==='running'){
      const link=vmConsoleLink({...page.target,identity:vm.identity},page.server);
      link.className='button-link';
      return link.outerHTML;
    }
    if(kind==='activity')return '<button data-view="jobs">Open Activity</button>';
    if(kind==='login'&&$('#machine-connect'))return '<button type="button" data-test-login>Verify login</button>';
    const section=kind==='login'?'overview':kind;
    const tab=machineTabs.find(([key])=>key===section);
    return tab?'<button type="button" data-check-section="'+tab[0]+'">Open '+tab[1]+'</button>':'';
  };
  const labels={attention:['exclamation-triangle','Check'],unknown:['question-circle','Unknown'],ok:['check-circle','OK'],info:['info-circle','Note']};
  const line=c=>{
    const [icon,label]=labels[c.status];
    return '<div class="check-line check-'+c.status+'"><span class="check-result"><i class="bi bi-'+icon+'" aria-hidden="true"></i> '+label+'</span>'+
      vmRow(c.title,c.detail,c.status==='ok'?'':action(c.action))+'</div>';
  };
  const access=report.can_check_access?'<div class="check-access"><div><strong>Can Proxmate reach this guest?</strong>'+
    '<p>Test the '+(vm.platform==='windows'?'Remote Desktop':'SSH')+' port without signing in. Windows uses a read-only listener check through the guest agent.</p></div>'+
    '<button type="button" data-check-access>'+(checkAccess?'Retest connection':'Test connection')+'</button></div>':'';
  const history=vm.jobs.find(j=>['failed','blocked','interrupted'].includes(j.status));
  const tail=history?'<div class="check-history">Recent '+esc(history.status)+' job for this VM ID'+
    '<button data-log="'+esc(history.id)+'">View job and advice</button></div>':'';
  const stamp=new Date(report.checked_at*1000).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'});
  panel.innerHTML=vmPanel('Troubleshoot','tools',retry,
    '<div class="check-summary" role="status"><strong>'+headline+'</strong><small>Checked at '+esc(stamp)+
    ' · No settings changed</small></div>'+rows.map(line).join('')+access+tail,'vm-checks');
  panel.onclick=event=>{
    const button=event.target.closest('button');
    if(!button||!active())return;
    if(button.hasAttribute('data-check-again'))return troubleshootMachine(page);
    if(button.hasAttribute('data-check-access'))return troubleshootMachine(page,true);
    if(button.dataset.checkSection)return selectMachineTab(page,button.dataset.checkSection,true);
    if(button.hasAttribute('data-test-login'))return openMachine(page.target,false,{refreshConnection:true,expectedIdentity:vm.identity,section:'troubleshoot'});
  };
}
