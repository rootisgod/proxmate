let notificationServer=null;
let observedJobs=null;

function toastHost(){
  const host=document.getElementById('toasts');
  const dialog=document.activeElement?.closest('dialog[open]')||[...document.querySelectorAll('dialog[open]')].at(-1);
  const heading=dialog?.querySelector(':scope > form > .modal-head');
  // Make space in the dialog instead of covering the confirmation or close buttons.
  if(heading){
    if(host.previousElementSibling!==heading)heading.after(host);
  }else{
    // On narrow screens the live region sits between the menu and the workspace.
    const main=document.querySelector('body > main');
    if(host.parentElement!==document.body||host.nextElementSibling!==main)document.body.insertBefore(host,main);
  }
  return host;
}

function showToast(message,{kind='info',jobId,remoteJobs=[],showTargetNames=false}={}){
  const host=toastHost(),card=document.createElement('div'),text=document.createElement('span');
  card.className='toast toast-'+kind;
  text.setAttribute('role',kind==='failure'?'alert':'status');
  card.append(text);host.append(card);text.textContent=message;
  if(remoteJobs.length){
    const actions=document.createElement('div');actions.className='toast-remote-actions';
    for(const job of remoteJobs){
      const {node,vmid,name}=job.target;
      actions.append(remoteButton(job.remote_kind,{node,vmid,job_id:job.id},job.server_id,name,showTargetNames?name||String(vmid):''));
    }
    card.append(actions);
  }
  if(jobId){
    const details=document.createElement('button');
    details.type='button';details.textContent='View log';
    details.onclick=()=>{card.remove();openJobLog(jobId)};
    card.append(details);
  }
  const close=document.createElement('button');
  close.type='button';close.className='toast-close';close.setAttribute('aria-label','Dismiss notification');close.textContent='×';
  close.onclick=()=>card.remove();card.append(close);
  while(host.childElementCount>4)host.firstElementChild.remove();
  if(!host.matches(':focus-within,:hover'))host.scrollTop=host.scrollHeight;
  const dismiss=()=>{if(!card.matches(':hover, :focus-within')&&!card.querySelector('button:disabled,[data-ssh-command]'))card.remove()};
  if(kind!=='failure'){
    setTimeout(dismiss,9000);
    card.addEventListener('focusout',()=>setTimeout(dismiss,9000));
    card.addEventListener('mouseleave',()=>setTimeout(dismiss,9000));
  }
}

document.addEventListener('close',()=>{if(document.getElementById('toasts')?.childElementCount)toastHost()},true);
document.addEventListener('toggle',e=>{
  if(e.target.tagName==='DIALOG'&&document.getElementById('toasts')?.childElementCount)toastHost();
},true);

function selectNotifications(id){
  if(id===notificationServer&&observedJobs)return;
  document.getElementById('toasts').replaceChildren();
  notificationServer=id;observedJobs=null;
  if(id){
    try{const saved=JSON.parse(sessionStorage.getItem('proxmate.jobs.'+id));if(saved?.states&&Number.isFinite(saved.since))observedJobs=saved}catch{}
  }
}

function saveObserved(){
  try{sessionStorage.setItem('proxmate.jobs.'+notificationServer,JSON.stringify(observedJobs))}catch{}
}

function announceJobs(rows,status){
  const labels={queued:'queued',running:'started',succeeded:'finished',failed:'failed',interrupted:'interrupted',blocked:'blocked by a prerequisite',cancelled:'cancelled'};
  const first=rows[0],single=rows.length===1;
  const label=first.target?.name||first.name||first.target?.vmid;
  const title=single?(first.action==='simple'?'Build':first.display_name||first.action||'Job')+(label?' · '+label:''):rows.length+' jobs';
  const remoteJobs=status==='succeeded'?rows.filter(j=>j.action==='simple' && j.server_id===notificationServer && ['rdp','ssh'].includes(j.remote_kind)):[];
  showToast(title+' '+labels[status],{kind:['failed','interrupted','blocked','cancelled'].includes(status)?'failure':status==='succeeded'?'success':'info',jobId:single?first.id:null,remoteJobs,showTargetNames:!single});
}

function submittedBuilds(rows){
  if(!rows.length)return;
  selectNotifications(serverInfo.id);
  observedJobs??={since:Date.now()/1000,states:{}};
  const fresh=rows.filter(j=>!observedJobs.states[j.id]);
  for(const j of fresh)observedJobs.states[j.id]='queued';
  saveObserved();
  if(fresh.length)announceJobs(fresh.map(j=>({...j,action:'simple'})),'queued');
}

function observeJobs(rows,id){
  selectNotifications(id);
  if(!id)return;
  const first=!observedJobs;
  observedJobs??={since:Math.max(0,...rows.map(j=>j.created||0)),states:{}};
  const next={},groups=new Map();
  for(const j of rows){
    if(j.server_id&&j.server_id!==id)continue;
    const status=j.status==='waiting'?'running':j.status,old=observedJobs.states[j.id];
    next[j.id]=status;
    if(first||old===status||(!old&&j.created<observedJobs.since))continue;
    if(!['queued','running','succeeded','failed','interrupted','blocked','cancelled'].includes(status))continue;
    if(!groups.has(status))groups.set(status,[]);
    groups.get(status).push(j);
  }
  if(first||JSON.stringify(observedJobs.states)!==JSON.stringify(next)){
    observedJobs.states=next;saveObserved();
  }
  for(const [status,items] of groups)announceJobs(items,status);
}

const firstInboxRead=new Map();
function inboxJobs(){
  return jobs.filter(job=>!job.server_id||job.server_id===serverInfo?.id)
    .sort((a,b)=>(b.updated||b.created)-(a.updated||a.created)).slice(0,30);
}

function updateInbox(){
  const button=$('#open-inbox'),dot=button.querySelector('span');
  const rows=inboxJobs(),completed=rows.filter(job=>!activeJob(job));
  const latest=completed[0]?.updated||completed[0]?.created||0;
  const server=serverInfo?.id;
  if(!firstInboxRead.has(server))firstInboxRead.set(server,latest);
  const saved=preference('preferences').readThrough;
  const seen=Number.isFinite(saved)?saved:firstInboxRead.get(server);
  const unread=job=>!activeJob(job)&&(job.updated||job.created)>seen;
  const count=completed.filter(unread).length;
  dot.hidden=!count;
  button.setAttribute('aria-label','Notifications'+(count?' · '+count+' unread':''));
  if(!$('#job-inbox').open)return;
  $('[data-read-inbox]').disabled=!count;
  const target=$('#inbox-items');
  if(activityError)target.innerHTML='<p role="alert">'+esc(activityError)+'</p>';
  else target.innerHTML=rows.map(job=>{
    const destination=job.target?.name||job.targets?.[0]?.name||job.target?.node||'';
    const timestamp=job.updated||job.created;
    const line=[destination,Number.isFinite(timestamp)?reportTime(timestamp):''].filter(Boolean).join(' · ');
    return '<button class="home-job'+(unread(job)?' unread':'')+'" data-inbox-job="'+esc(job.id)+'"><span>'+
      (unread(job)?'<span class="visually-hidden">Unread </span>':'')+'<strong>'+esc(jobLabel(job))+'</strong>'+
      '<small>'+esc(line)+'</small></span><span class="pill '+esc(job.status)+'">'+esc(job.status)+'</span></button>';
  }).join('')||'<p>Job updates will appear here.</p>';
}

function openInbox(){
  if($('dialog[open]'))return;
  $('#job-inbox').showModal();
  updateInbox();
}
document.addEventListener('DOMContentLoaded',()=>{
  const inbox=$('#job-inbox');
  $('#open-inbox').onclick=openInbox;
  $('[data-close-inbox]').onclick=()=>inbox.close();
  $('[data-open-activity]').onclick=()=>{inbox.close();navigateWorkspace('jobs')};
  $('[data-read-inbox]').onclick=()=>{
    const latest=inboxJobs().find(job=>!activeJob(job));
    if(!latest)return;
    savePreference('preferences',{...preference('preferences'),readThrough:latest.updated||latest.created});
    updateInbox();
  };
  $('#inbox-items').onclick=event=>{
    const button=event.target.closest('[data-inbox-job]');
    if(button){inbox.close();openJobLog(button.dataset.inboxJob)}
  };
  window.addEventListener('workspacepreferences',()=>{if(serverInfo)updateInbox()});
},{once:true});
