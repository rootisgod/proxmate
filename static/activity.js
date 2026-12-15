// Poll the newest summaries and all active jobs independently of the page the user is browsing.
let activityFeed=null,activityError='';
const activeJob=job=>['queued','waiting','running'].includes(job.status);

function readActivityFeed(poll=false){
  const tag=poll&&!activityError&&activityFeed?.etag;
  return api('activity',null,tag?{'If-None-Match':tag}:{},'activity');
}

function acceptActivityFeed(feed){
  const next=feed.jobs.concat(feed.older_active);
  const changed=Boolean(activityError)||!activityFeed||activityFeed.counts.all!==feed.counts.all||
    next.length!==jobs.length||next.some((job,i)=>job.id!==jobs[i].id||job.status!==jobs[i].status||
      job.prerequisites_remaining!==jobs[i].prerequisites_remaining||job.wait_deadline!==jobs[i].wait_deadline||
      job.summary_unavailable!==jobs[i].summary_unavailable);
  activityFeed=feed;
  activityError='';
  jobs=next;
  observeJobs(jobs,serverInfo.connected?serverInfo.id:null);
  if(changed)updateInbox();
  return changed;
}

function jobLabel(job){
  if(job.display_name)return job.display_name;
  if(job.action==='lab-power')return {start:'Start lab',shutdown:'Shut down lab',restart:'Restart lab'}[job.operation];
  if(job.action==='simple')return 'Build machine';
  return String(job.operation||job.action).replaceAll('-',' ').replace(/^./,c=>c.toUpperCase());
}

function jobTarget(job){
  if(job.summary_unavailable)return 'Job details unavailable';
  const targets=job.targets?.length?job.targets:[job.target||{}];
  const lines=targets.map(t=>[t.name||t.label||t.filename||t.archive,t.node,t.vmid?'VM '+t.vmid:'',
    t.source?'From VM '+t.source:''].filter(Boolean).join(' · '));
  const name=['lab-power','lab-maintenance','lab-readiness','lab-experience','lab-network'].includes(job.action)?esc(job.target.name):'';
  if(lines.length===1)return (name?name+'<small>':'')+esc(lines[0]||'—')+(name?'</small>':'');
  return '<details><summary>'+(name?name+' · ':'')+lines.length+' machines</summary>'+lines.map(line=>'<small>'+esc(line)+'</small>').join('')+'</details>';
}

function jobProgress(job){
  const remaining=job.prerequisites_remaining;
  if(remaining)return remaining+(remaining===1?' prerequisite left':' prerequisites left');
  if(job.wait_deadline)return 'Guest setup deadline '+new Date(job.wait_deadline*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
  if(job.status==='blocked')return 'Prerequisite unsuccessful';
  return '';
}

function activity(rows){
  const date=new Intl.DateTimeFormat(undefined,{year:'numeric',month:'short',day:'numeric'});
  const time=new Intl.DateTimeFormat(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const body=rows.map(job=>{
    const created=new Date(job.created*1000);
    const deployment=job.lab_run_id&&serverInfo?.connected&&job.server_id===serverInfo.id?
      '<button type="button" data-activity-lab="'+esc(job.lab_run_id)+'">Deployment</button>':'';
    const progress=jobProgress(job);
    const log=job.summary_unavailable?'':`<button type="button" data-log="${esc(job.id)}" data-job-label="${esc(jobLabel(job))}"
      aria-label="View log for ${esc(jobLabel(job))}, job ${esc(job.id.slice(0,8))}">View log</button>`;
    return `<tr data-job-row="${esc(job.id)}"><td class="job-action"><strong>${esc(jobLabel(job))}</strong><small>${esc(job.id.slice(0,8))}</small></td>
      <td class="job-target">${jobTarget(job)}</td>
      <td class="job-state"><span class="pill ${esc(job.status)}">${esc(job.status)}</span>${progress?'<small>'+esc(progress)+'</small>':''}</td>
      <td class="job-submitted">${esc(date.format(created))}<small>${esc(time.format(created))}</small></td>
      <td class="job-actions"><div class="row-actions">${deployment}${log}</div></td></tr>`;
  });
  return '<div class="activity-rows">'+table(['Operation','Target','Status','Submitted','Details'],body)+'</div>';
}

function replaceActivityRows(result,rows){
  const expanded=new Set([...result.querySelectorAll('details[open]')].map(d=>d.closest('tr').dataset.jobRow));
  const active=document.activeElement,focused=result.contains(active)&&active.closest('tr')?.dataset.jobRow;
  result.innerHTML=activity(rows);
  if(!focused&&!expanded.size)return;
  for(const row of result.querySelectorAll('tr[data-job-row]')){
    if(expanded.has(row.dataset.jobRow))row.querySelector('details')?.setAttribute('open','');
    if(row.dataset.jobRow===focused){
      const selector=active.matches('summary')?'summary':active.dataset.log?'[data-log]':'[data-activity-lab]';
      row.querySelector(selector)?.focus({preventScroll:true});
    }
  }
}

function showActivityWarning(message){
  activityError=message;
  const warning=$('#activity-warning');
  if(!warning)return;
  warning.hidden=!message;
  warning.querySelector('span').textContent=message?'Job history unavailable. '+message:'';
}

function renderActivity(){
  const panel=$('#activity-panel');
  if(panel){panel.refresh();return}
  const filters=[['all','All jobs'],['active','In progress'],['attention','Needs attention']];
  $('#content').innerHTML=title('Activity','Find builds, script runs and other operations across the full job history.')+
    `<section id="activity-panel" aria-label="Job history">
      <div class="panel activity-tools">
        <form role="search"><label for="activity-search">Find a job</label><div>
          <input type="search" id="activity-search" maxlength="128" placeholder="Name, node, VM ID or job ID">
          <button type="submit">Search</button><button type="button" id="activity-clear" hidden>Clear</button>
        </div></form>
        <div class="activity-filters inventory-filters" role="group" aria-label="Filter jobs">${filters.map(([key,label])=>
          `<button type="button" data-activity-filter="${key}">${label} <span></span></button>`).join('')}
        </div>
      </div>
      <div id="activity-warning" role="alert" hidden><span></span><button type="button" id="activity-retry">Retry</button></div>
      <div class="activity-pages" id="activity-pages"><span role="status" tabindex="-1"></span>
        <button type="button" data-page="newer">Newer</button><button type="button" data-page="older">Older</button>
      </div>
      <div id="activity-results"></div>
      <div class="activity-pages" id="activity-bottom" hidden>
        <button type="button">Newer</button><button type="button">Older</button>
      </div>
    </section>`;
  const root=$('#activity-panel'),search=$('#activity-search'),clear=$('#activity-clear');
  const result=$('#activity-results'),status=$('#activity-pages span');
  const newer=$('[data-page=newer]'),older=$('[data-page=older]');
  const bottom=$('#activity-bottom');
  let filter='all',query='',cursors=[null],next=null,revision=0;
  const buttons=[...root.querySelectorAll('[data-activity-filter]')];

  function reset(){
    cursors=[null];
    load();
  }

  async function load(){
    const current=++revision,before=cursors.at(-1);
    clear.hidden=!query;
    for(const button of buttons){
      const key=button.dataset.activityFilter;
      button.setAttribute('aria-pressed',String(key===filter));
      button.querySelector('span').textContent=activityFeed?.counts[key]??'';
    }
    showActivityWarning(activityError);
    bottom.hidden=true;
    if(!activityFeed||activityError&&!activityFeed.counts.all){
      newer.hidden=older.hidden=true;
      status.textContent=activityError?'':'Loading jobs…';
      result.replaceChildren();
      return;
    }
    let page=activityFeed;
    if(!before&&!query&&filter==='active'){
      page={jobs:jobs.filter(activeJob),next_before:null};
    }else if(before||query||filter!=='all'){
      const params=new URLSearchParams();
      if(filter!=='all')params.set('filter',filter);
      if(query)params.set('q',query);
      if(before)params.set('before',before);
      status.textContent='Looking for jobs…';
      newer.disabled=older.disabled=true;
      result.setAttribute('aria-busy','true');
      try{
        page=await api('activity?'+params);
      }catch(error){
        if(!root.isConnected||current!==revision)return;
        result.innerHTML='<div class="build-empty" role="alert"><strong>'+esc(error.message)+'</strong><button type="button">Retry</button></div>';
        result.querySelector('button').onclick=load;
        status.textContent='Could not load jobs.';
        newer.hidden=!before;older.hidden=true;
        return;
      }finally{
        if(current===revision){
          newer.disabled=older.disabled=false;
          result.removeAttribute('aria-busy');
        }
      }
      if(!root.isConnected||current!==revision)return;
    }
    newer.disabled=older.disabled=false;
    result.removeAttribute('aria-busy');
    next=page.next_before;
    newer.hidden=!before;older.hidden=!next;
    bottom.hidden=page.jobs.length<10||(!before&&!next);
    bottom.firstElementChild.hidden=newer.hidden;
    bottom.lastElementChild.hidden=older.hidden;
    const count=page.jobs.length;
    status.textContent=(activityError?'Last available history · ':'')+(before||next?'Page '+cursors.length+' · ':'')+count+' '+(count===1?'job':'jobs')+
      (query?' matching “'+query+'”':'');
    if(count){
      replaceActivityRows(result,page.jobs);
      return;
    }
    const empty=query||before?'No matching jobs':filter==='active'?'No jobs in progress':
      filter==='attention'?'No failed, interrupted or blocked jobs':'No jobs yet';
    const filtered=query||before||filter!=='all';
    const actions=serverInfo?.connected?'<button type="button" data-view="create">Create machine</button>'+
      '<button type="button" data-view="run-scripts">Run scripts</button>':'<button type="button" data-view="server">Connect a server</button>';
    result.innerHTML='<div class="build-empty"><span class="bi bi-activity" aria-hidden="true"></span><strong>'+empty+'</strong>'+
      (filtered?'<button type="button">Show all jobs</button>':'<div class="row-actions">'+actions+'</div>')+'</div>';
    if(filtered)result.querySelector('button').onclick=()=>{
      filter='all';search.value=query='';reset();search.focus();
    };
  }

  root.refresh=load;
  search.form.onsubmit=event=>{event.preventDefault();query=search.value.trim();reset()};
  search.onsearch=()=>{if(!search.value&&query){query='';reset()}};
  clear.onclick=()=>{search.value=query='';reset();search.focus()};
  for(const button of buttons)button.onclick=()=>{filter=button.dataset.activityFilter;reset()};
  function turnPage(){
    load();
    status.focus({preventScroll:true});
    status.scrollIntoView?.({block:'start'});
  }
  bottom.firstElementChild.onclick=newer.onclick=()=>{if(cursors.length>1){cursors.pop();turnPage()}};
  bottom.lastElementChild.onclick=older.onclick=()=>{if(next){cursors.push(next);turnPage()}};
  $('#activity-retry').onclick=()=>withBusyButton($('#activity-retry'),refresh);
  load();
}

document.addEventListener('click',event=>{
  const button=event.target.closest('button[data-activity-lab]');
  if(button)openLabRun(button.dataset.activityLab);
});
