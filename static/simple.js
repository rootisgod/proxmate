/* Everyday flows. Secrets and drafts stay in memory and are cleared on close. */
let simpleDraft=null,simpleStep=0,simpleOptions=null,simplePlan=null,simpleBusy=false;
let editionLookup=0, buildLookup=0;
let simpleReviewFrom=1, softwareVisited=false;

let buildPurpose='vm';
const buildPlatforms=[
  ['windows','Windows Server','windows','Unattended setup, WinRM and Windows roles'],
  ['ubuntu','Ubuntu','ubuntu','Ubuntu Server LTS, cloud images and packages'],
  ['debian','Debian','disc','Unattended Debian installation and packages'],
  ['rocky','Rocky Linux','layers','Kickstart installation and packages']
];

function filterBuildShelf(area,label){
  const rows=[...area.querySelectorAll('.saved-build')];
  if(rows.length<6)return;
  const heading=area.querySelector('h2');
  heading.insertAdjacentHTML('afterend','<input type="search" aria-label="'+label+'" placeholder="'+label+'">');
  area.insertAdjacentHTML('beforeend','<p role="status" hidden>No matches. Try a different name.</p>');
  const filter=area.querySelector('input'),empty=area.querySelector('[role=status]');
  filter.oninput=()=>{
    const words=filter.value.trim().toLowerCase().split(/\s+/);
    for(const row of rows){
      const text=row.querySelector('span').textContent.toLowerCase();
      row.hidden=!words.every(word=>text.includes(word));
    }
    empty.hidden=rows.some(row=>!row.hidden);
  };
}

function templateShelf(templates){
  if(!templates.length)return '';
  return '<section class="template-shelf build-shelf panel"><h2>Available templates</h2>'+
    templates.sort((a,b)=>inventoryNames.compare(machineName(a),machineName(b))).map(t=>{
      const details=[t.node,'VM '+t.vmid,t.maxcpu&&t.maxcpu+' vCPU',t.maxmem&&inventorySize(t.maxmem)+' RAM',...guestTags(t)];
      return '<div class="saved-build"><span>'+esc(machineName(t))+'<small>'+esc(details.filter(Boolean).join(' · '))+'</small></span>'+
        '<button type="button" data-clone-template="'+esc(t.vmid)+'" aria-label="Clone '+esc(machineName(t))+'"><span class="bi bi-copy" aria-hidden="true"></span> Clone</button></div>';
    }).join('')+'</section>';
}

function renderCreateWorkspace(){
  const templates=state.resources.filter(r=>r.type==='qemu'&&r.template);
  const purposes=[['vm','Virtual machine','pc-display'],['template','Reusable template','layers']];
  $('#content').innerHTML=title('Create machine','Build a working VM or prepare a template for cloning.',
    '<div class="row-actions"><a href="#labs/blueprints" class="blueprint-link"><span aria-hidden="true" class="bi bi-grid"></span> Lab blueprints</a>'+
    '<button data-view="media"><span aria-hidden="true" class="bi bi-disc"></span> ISO library</button></div>')+
    '<section class="create-platforms"><div class="create-heading"><h2>Operating system</h2><div class="purpose-switch" role="group" aria-label="Build type">'+
    purposes.map(([id,label,glyph])=>`<button type="button" data-build-purpose="${id}" aria-pressed="${id===buildPurpose}"><span class="bi bi-${glyph}" aria-hidden="true"></span> ${label}</button>`).join('')+
    '</div></div><div class="platform-grid">'+buildPlatforms.map(([id,name,glyph,detail])=>
      `<button class="platform-card platform-${id}" data-simple="${id}" data-purpose="${buildPurpose}"><span class="platform-mark bi bi-${glyph}" aria-hidden="true"></span><strong>${name}</strong><small>${detail}</small><span class="platform-arrow bi bi-arrow-right" aria-hidden="true"></span></button>`).join('')+
    '</div></section>'+domainLabStarter()+'<section id="saved-builds" class="build-shelf panel" aria-label="Saved builds" hidden></section>'+
    templateShelf(templates);
  if(templates.length)filterBuildShelf($('.template-shelf'),'Search templates');
  $('[data-domain-lab]').hidden=buildPurpose!=='vm';
  for(const button of document.querySelectorAll('[data-build-purpose]'))button.onclick=()=>{
    buildPurpose=button.dataset.buildPurpose;
    $('[data-domain-lab]').hidden=buildPurpose!=='vm';
    for(const choice of document.querySelectorAll('[data-build-purpose]'))choice.setAttribute('aria-pressed',String(choice===button));
    for(const card of document.querySelectorAll('.platform-card'))card.dataset.purpose=buildPurpose;
  };
  loadGuidedRecipes($('#saved-builds'));
}

function simpleRender(){
  if(view==='home'){renderHome();return true}
  if(view==='updates'){renderGuestUpdates();return true}
  if(view==='machines'){renderMachines();return true}
  if(view==='topology'||view==='health'){renderLabInsights(view);return true}
  if(view==='create'){renderCreateWorkspace();return true}
  if(view==='labs'){renderLabsWorkspace();return true}
  if(view==='media'){renderMediaWorkspace();return true}
  if(!['scripts','run-scripts'].includes(view))return false;
  if(view==='run-scripts'){renderRunScripts();return true}
  if(!mg){
    $('#content').innerHTML=title('Script library','Loading scripts…');
    if(!mgLoading){
      mgLoading=true;
      loadManagement().then(render).catch(error=>{
        if(view!=='scripts')return;
        $('#content').innerHTML=title('Script library','Scripts could not be loaded.')+'<p role="alert">'+esc(error.message)+'</p><button id="retry-library">Retry</button>';
        $('#retry-library').onclick=render;
      }).finally(()=>mgLoading=false);
    }
  }else $('#content').innerHTML=scriptLibrary();
  return true;
}

function openSimpleMedia(os,node,source,agent_iso){
  return openSimple(os,'vm','',null,{node,source,agent_iso});
}

async function openSimple(os='windows',purpose='vm',filename='',sourceTemplate=null,mediaChoice=null,sizing=null){
  if(!state){view='server';render();return notice('Connect your Proxmox server first.')}
  try{
    if(!serverInfo.ssh_fingerprint&&!sourceTemplate&&(mediaChoice||sizing||!(os==='windows'&&purpose==='vm'&&!filename&&windowsTemplates().length))){
      view='server';render();
      $('.server-advanced').open=true;
      $('#server-form [name=ssh_fingerprint]').focus();
      return notice('Add the verified SSH fingerprint and save the connection to enable machine builds.');
    }
    const serverId=serverInfo.id, origin=view, lookup=++buildLookup;
    const [options,tasks]=await Promise.all([api('simple/options'),api('manage/tasks')]);
    if(lookup!==buildLookup||view!==origin||serverInfo.id!==serverId||!serverInfo.connected)return;
    simpleOptions={...options,tasks};
    if(sourceTemplate&&!simpleOptions.destinations.some(n=>n.node===sourceTemplate.node)){
      return notice('The selected template’s node needs online disk and ISO storage and an available network bridge.');
    }
    const defaultClone=sourceTemplate||(!sizing&&os==="windows"&&!serverInfo.ssh_fingerprint&&purpose==="vm"?windowsTemplates().find(t=>simpleOptions.destinations.some(n=>n.node===t.node)):null);
    const desiredNode=mediaChoice?.node||defaultClone?.node;
    const dest=desiredNode?simpleOptions.destinations.find(n=>n.node===desiredNode):simpleOptions.destinations[0];
    if(!dest)throw Error('No eligible build destination. Check online storage and a network bridge on the selected node.');
    if(mediaChoice){
      const choices=os==='windows'?[...dest.isos,...simpleOptions.local_isos]:dest[os+'_isos']||[];
      if(!choices.some(i=>i.id===mediaChoice.source))throw Error('This installer is no longer available to the build wizard on this node. Refresh the ISO library.');
      if(mediaChoice.agent_iso&&!dest.driver_isos.includes(mediaChoice.agent_iso))throw Error('The selected guest tools ISO is no longer available on this node.');
    }
    const used=new Set([...state.resources.map(g=>g.name),...jobs.filter(j=>['queued','running','waiting'].includes(j.status)).map(j=>j.target?.name)].filter(Boolean).map(name=>name.toLowerCase()));
    const prefix=os==='windows'?'win-server':os;
    let name=prefix;
    for(let index=2;used.has(name);index++)name=prefix.slice(0,11-String(index).length)+'-'+index;
    const linuxIso=os!=='windows'&&dest[os+'_isos']?.length;
    simpleDraft={os,purpose,source_kind:defaultClone?'template':os==='ubuntu'&&!linuxIso?'cloud':'iso',template_id:defaultClone?.vmid,data_disks:[],count:1,name,profile:linuxProfiles[os]||'ubuntu-24.04',username:os==='windows'?'ubuntu':os,password:'',
      node:dest.node,storage:dest.storage,iso_storage:dest.iso_storage,bridge:dest.bridge,management_cidr:dest.management_cidr,agent_iso:dest.agent_iso,
      cores:2,memory_gb:os==='windows'||linuxIso?4:2,disk:os==='windows'?64:32,locale:'en-GB',timezone:'GMT Standard Time',packages:'',chocolatey:false,features:[],scriptSteps:[]};
    simpleStep=0;simplePlan=null;simpleBusy=false;$('#simple-fields').inert=false;$('#simple-back').disabled=false;
    if(mediaChoice){
      Object.assign(simpleDraft,{source_kind:'iso',source:mediaChoice.source});
      if(mediaChoice.agent_iso)Object.assign(simpleDraft,{agent_iso:mediaChoice.agent_iso,agent_manual:true});
    }
    if(sizing){
      const windows=os==='windows', installer=simpleDraft.source_kind==='iso';
      if(sizing.cores)simpleDraft.cores=sizing.cores;
      simpleDraft.memory_gb=Math.max(windows?4:installer?3:1,sizing.memory?Math.ceil(sizing.memory/1024):simpleDraft.memory_gb);
      if(sizing.disk)simpleDraft.disk=Math.max(windows?64:installer?16:8,sizing.disk);
    }
    if(filename)simpleDraft.source='library:'+filename;
    if(os==='windows'&&(mediaChoice||filename))simpleDraft.all_media=!simpleSources().find(s=>s.id===simpleDraft.source)?.windows_label;
    softwareVisited=false;
    setBuildBusy(false);
    drawSimple();$('#simple-dialog').showModal();focusSimpleStep();if(os==='windows')await loadEditions();
  }catch(e){notice(e.message)}
}

function simpleSources(){
  const dest=simpleOptions.destinations.find(n=>n.node===simpleDraft.node);
  return windowsMedia(dest,simpleOptions.local_isos);
}

const linuxNames={ubuntu:'Ubuntu',debian:'Debian',rocky:'Rocky Linux'};
function buildLoginChoice(os,defaults,selected,username){
  const windows=os==='windows',login=defaults?.[windows?'windows':'linux'];
  if(!login||(!windows&&username&&username!==login.username))return '';
  return ws('build_credential_id','Proxmate login',[[login.id,login.name+' · '+login.username+' (default)'],
    ['',windows?'Enter a separate Administrator password':'Generate a separate SSH key']],selected??login.id);
}
function bindBuildLogin(area){
  const select=area.querySelector('[name=build_credential_id]');
  if(!select)return;
  select.onchange=()=>{
    for(const field of area.querySelectorAll('[name=password],[name=username]')){
      field.disabled=!!select.value;field.closest('.guided-field,label').hidden=field.disabled;
    }
  };
  select.onchange();
}
const linuxProfiles={ubuntu:'ubuntu-24.04',debian:'debian-13',rocky:'rocky-10'};

function linuxSourceFields(d,dest){
  const label=linuxNames[d.os];
  const isos=dest[d.os+'_isos']||[];
  const templates=simpleOptions[d.os+'_templates']||[];
  const sources=[['iso',(simpleOptions[d.os]?.release||label)+' installer ISO']];
  if(d.os==='ubuntu')sources.push(['cloud','Ubuntu cloud image']);
  if(d.purpose==='vm'&&templates.length)sources.push(['template',label+' template']);
  const fields=ws('source_kind','Install from',sources,d.source_kind);
  if(d.source_kind==='template'){
    const selected=templates.find(t=>t.vmid===Number(d.template_id))||templates[0];
    if(!selected)return fields+'<p>No '+label+' templates are available.</p>';
    d.template_id=selected.vmid;
    return fields+ws('template_id','Source template',templates.map(t=>[t.vmid,t.name+' · '+t.node+' / '+t.vmid]),d.template_id)+
      ws('clone_mode','Copy type',[['full','Full copy'],['linked','Linked copy']],d.clone_mode||'full');
  }
  if(d.source_kind==='cloud')
    return fields+ws('profile','Ubuntu version',Object.entries(simpleOptions.profiles),d.profile);
  if(!isos.some(iso=>iso.id===d.source))d.source=isos[0]?.id||'';
  if(!isos.length&&d.os==='rocky')return fields+'<p>Add a Rocky Linux 10 x86_64 DVD, Minimal or Boot ISO to the ISO library.</p>';
  if(!isos.length&&d.os==='debian')return fields+'<p>Add a Debian 13 amd64 DVD-1 or netinst ISO to the ISO library.</p>';
  if(!isos.length)return fields+'<p>Add an Ubuntu Server 22.04, 24.04 or 26.04 LTS amd64 live installer ISO or choose the cloud image.</p>';
  return fields+ws('source','Installer ISO',isos.map(iso=>[iso.id,iso.label]),d.source)+
    (d.os==='ubuntu'&&simpleOptions.ubuntu?.install_sources?ws('ubuntu_install_source','Installation size',
      Object.entries(simpleOptions.ubuntu.install_sources),d.ubuntu_install_source||'ubuntu-server'):'');
}

function collectSimple(){
  if(!simpleDraft)return;
  const form=$('#simple-form');
  for(const field of form.elements){
    if(!field.name||field.disabled||field.closest('[data-build-sequence]'))continue;
    if(!['checkbox','radio'].includes(field.type)||field.checked)simpleDraft[field.name]=field.value;
  }
  form.querySelectorAll('input[type=checkbox][name]').forEach(i=>{if(!i.closest('[data-build-sequence]')&&!['feature','common_program','windows_setting'].includes(i.name))simpleDraft[i.name]=i.checked});
  if(simpleStep===0&&simpleDraft.os==='windows')collectDataDisks(simpleDraft,form);
  if(simpleStep===1){
    simpleDraft.scriptSteps=form.querySelector('[data-build-sequence]').sequence.steps();
    simpleDraft.packages=form.elements.packages.value;
    simpleDraft.common_programs=[...form.querySelectorAll('[name=common_program]:checked:not(:disabled)')].map(i=>i.value);
    simpleDraft.windows_settings=[...form.querySelectorAll('[name=windows_setting]:checked:not(:disabled)')].map(i=>i.value);
    for(const key of ['common_program','windows_setting'])delete simpleDraft[key];
    simpleDraft.features=[...form.querySelectorAll('[name=feature]:checked')].map(i=>i.value);

  }
}

async function loadEditions(){
  if(!simpleDraft||simpleDraft.os!=='windows'||simpleDraft.source_kind==='template')return;
  const draft=simpleDraft,source=draft.source,lookup=++editionLookup;
  const current=()=>simpleDraft===draft&&editionLookup===lookup;
  $('#simple-retry-iso').hidden=true;
  $('#simple-error').textContent='';
  draft.editions=[];delete draft.edition;delete draft.edition_identity;
  showEditionPlaceholder(draft);
  setBuildBusy(true);
  if(!source){
    $('#simple-next').removeAttribute('aria-busy');
    reviewProgress('');
    $('#simple-error').textContent='Choose a Windows Server ISO to continue.';
    return;
  }
  reviewProgress('Reading Windows editions from your ISO…');
  try{
    const revision=simpleSources().find(s=>s.id===source)?.revision;
    const cacheKey=revision&&JSON.stringify([serverInfo.id,draft.node,source,revision]);
    const result=(cacheKey&&editionCache.get(cacheKey))||await api('simple/editions',{node:draft.node,source});
    if(!current())return;
    if(!result.editions.length)throw Error('No Windows editions found on this ISO.');
    if(cacheKey){if(editionCache.size>=64)editionCache.delete(editionCache.keys().next().value);editionCache.set(cacheKey,result)}
    draft.edition_identity=result.identity;draft.editions=result.editions;
    draft.edition=String(preferredWindowsEdition(result.editions).index);
    const select=$('#simple-form [name=edition]');
    select.replaceChildren(...draft.editions.map(e=>new Option(e.label,e.index)));
    select.value=draft.edition;select.disabled=false;
    reviewProgress('');
    setBuildBusy(false);
  }catch(e){
    if(!current())return;
    $('#simple-next').removeAttribute('aria-busy');
    $('#simple-retry-iso').hidden=false;showEditionPlaceholder(draft);
    reviewProgress('');$('#simple-error').textContent=e.message;
  }
}

function bulkChoiceButtons(label){
  return '<div class="choice-actions"><button type="button" data-select-group="all" aria-label="Select all '+esc(label)+'">Select all</button>'+
    '<button type="button" data-select-group="none" aria-label="Clear '+esc(label)+'">Clear</button></div>';
}

function bulkChoices(label, options) {
  return '<div class="bulk-choices"><div class="choices-head"><h3>'+esc(label)+'</h3>'+bulkChoiceButtons(label)+'</div>'+
    '<div class="choice-grid">'+options+'</div></div>';
}

function softwareFields(d){
  const windows=d.os==='windows';
  const linux=simpleOptions[d.os];
  const fresh=windows?freshWindowsSettings(d):linux?{
    settings:d.os==='ubuntu'?'<h3>Ubuntu settings</h3>'+ws('ubuntu_firewall','Firewall',Object.entries(linux.firewall),d.ubuntu_firewall||'default')+
      ws('ubuntu_updates','Updates after installation',Object.entries(linux.updates),d.ubuntu_updates||'default'):'',
    apps:'<h3>Common packages</h3><div class="choice-grid">'+linux.packages.map(p=>
      '<label class="check"><input type="checkbox" name="common_program" value="'+esc(p.id)+'" '+((d.common_programs||[]).includes(p.id)?'checked':'')+'>'+esc(p.name)+'</label>').join('')+'</div>'
  }:{};
  const sections=[];
  if(fresh.settings) sections.push(['settings','Customisations',fresh.settings]);
  sections.push(['apps','Packages',(fresh.apps||'')+
    '<div class="package-entry">'+(windows?wc('chocolatey','Set up Chocolatey',d.chocolatey):'')+
    '<label>Packages to install<textarea rows="2" name="packages" '+(windows&&!d.chocolatey?'disabled ':'')+'placeholder="'+(windows?'7zip, git':'curl, git')+'">'+esc(d.packages||'')+
    '</textarea></label><div class="package-help"><small>Separate package IDs with commas or spaces.</small>'+
    (windows?'<a href="https://community.chocolatey.org/packages" target="_blank" rel="noopener noreferrer">Browse Chocolatey packages</a>':'')+'</div></div>']);
  if(windows) sections.push(['features','Server features','<h3>Windows Server features</h3><div class="choice-grid">'+simpleOptions.features.map(f=>
    '<label class="check"><input type="checkbox" name="feature" value="'+esc(f.id)+'" '+((d.features||[]).includes(f.id)?'checked':'')+'>'+esc(f.name)+'</label>').join('')+
    '</div><p class="subtle">Windows may restart to finish installing a feature.</p>']);
  sections.push(['scripts','Scripts','<div data-build-sequence></div>']);
  const preferred=d.software_section||(d.scriptSteps?.length?'scripts':'');
  const active=sections.some(([id])=>id===preferred)?preferred:sections[0][0];
  return '<div class="software-picker"><div class="software-sections" role="group" aria-label="Software categories">'+sections.map(([id,label])=>
    '<button type="button" data-section="'+id+'" aria-controls="software-'+id+'" aria-pressed="'+(id===active)+'">'+label+
    '<span class="section-count" hidden></span></button>').join('')+'</div>'+sections.map(([id,label,body])=>
    '<section class="software-pane" id="software-'+id+'" aria-label="'+label+'" '+(id===active?'':'hidden')+'>'+body+'</section>').join('')+'</div>';
}

const domainBuildWarning='Domain changes need a single working VM. Remove the domain step or go back to change the machine.';
function supportsDomainBuild(d){
  return d.purpose==='vm'&&Number(d.count||1)===1;
}

function bindSoftware(root,d){
  const picker=root.querySelector('.software-picker');
  if(!picker) return;
  const buttons=[...picker.querySelectorAll('[data-section]')];
  const platform=d.os==='windows'?'windows':'linux';
  const catalog=simpleOptions.tasks;
  const compatible=t=>t.kind && (!isDomainChange(t.id)||supportsDomainBuild(d));
  const occupied=[...(d.source_kind==='template'?[]:simpleOptions.iso_setup_letters||[]),...(d.data_disks||[]).map(disk=>disk.letter)];

  const paneFor=button=>picker.querySelector('#software-'+button.dataset.section);
  function counts(){
    for(const button of buttons){
      const pane=paneFor(button);
      let count=button.dataset.section==='scripts'?(d.scriptSteps||[]).length:pane.querySelectorAll('input[type=checkbox]:checked:not(:disabled,[data-script-param])').length;
      const packages=pane.querySelector('[name=packages]');
      if(packages&&!packages.disabled){
        const names=[...pane.querySelectorAll('[name=common_program]:checked')].map(i=>i.value);
        const entered=packages.value.trim().split(/[\s,]+/).filter(Boolean);
        const unique=new Set([...names,...entered].map(p=>d.os==='windows'?p.toLowerCase():p));
        count+=unique.size-names.length;
      }
      const badge=button.querySelector('.section-count');badge.hidden=!count;badge.textContent=String(count);
    }
  }
  picker.onclick=e=>{
    const button=e.target.closest('button');if(!button) return;
    if(button.dataset.section){
      d.software_section=button.dataset.section;
      for(const item of buttons){
        item.setAttribute('aria-pressed',String(item===button));paneFor(item).hidden=item!==button;
      }
      root.scrollTop=0;
    }else if(button.hasAttribute('data-select-group')){
      const chosen=button.dataset.selectGroup==='all';
      for(const input of button.closest('.bulk-choices').querySelectorAll('input[type=checkbox]:not(:disabled)'))input.checked=chosen;
      counts();
    }
  };
  picker.oninput=counts;
  picker.onchange=e=>{
    if(e.target.name==='chocolatey')picker.querySelector('[name=packages]').disabled=!e.target.checked;
    counts();
  };
  picker.addEventListener('invalid',e=>{
    if(e.target.hasAttribute('data-task-input') && e.target.closest('.software-pane').hidden)
      picker.querySelector('[data-section=scripts]').click();
  },true);
  const host=root.querySelector('[data-build-sequence]');
  host.sequence=mountScriptSequence(host,{
    catalog,authorPlatform:platform,compatible,catalogView:'list',steps:d.scriptSteps,occupied,
    onChange:steps=>{
      d.scriptSteps=steps;
      if($('#simple-error').textContent===domainBuildWarning&&steps.every(step=>compatible(step.item)))$('#simple-error').textContent='';
      counts();
    }
  });
  if(d.scriptSteps.some(step=>!compatible(step.item))){
    picker.querySelector('[data-section=scripts]').click();
    $('#simple-error').textContent=domainBuildWarning;
  }
  counts();
}

function enabledPackageText(d){
  return d.os==='windows'&&!d.chocolatey?'':d.packages||'';
}

function selectedSoftware(d){
  const tasks=[];const windows=d.os==='windows';const entered=enabledPackageText(d).split(/[\s,]+/).filter(Boolean);
  const packages=[...new Set([...(d.common_programs||[]),...entered].map(p=>windows?p.toLowerCase():p))];
  if(windows&&d.features?.includes('NET-Framework-Core'))tasks.push({id:'windows-feature',params:{feature:'NET-Framework-Core'}});
  if(windows&&(d.chocolatey||packages.length))tasks.push({id:'install-chocolatey',params:{}});
  packages.forEach(p=>tasks.push({id:windows?'chocolatey-package':'linux-package',params:{package:p}}));
  if(windows)(d.features||[]).filter(f=>f!=='NET-Framework-Core').forEach(f=>tasks.push({id:'windows-feature',params:{feature:f}}));
  for(const step of d.scriptSteps||[])tasks.push({...step.ref,params:step.params});
  return tasks;
}

function buildReview(p,windows,withConfirmation=true){
  const first=p.machines[0];
  const machine=m=>esc(m.name)+' · VM '+esc(m.vmid);
  const tasks=p.tasks.map(t=>{
    const values=Object.values(t.params||{}).map(taskValueText).join(', ');
    return '<li>'+esc(t.name)+(values?' <span class="review-values">· '+esc(values)+'</span>':'')+'</li>';
  }).join('');
  const risks=p.tasks.filter(t=>t.dangerous).map(t=>t.name);
  const specs=[
    ['Source', esc(p.edition)+(p.clone_mode?' · '+esc(p.clone_mode)+' clone':'')],
    ['Hardware',esc(first.cores)+' vCPU · '+esc(first.memory/1024)+' GiB RAM · '+esc(first.disk)+' GiB system disk'],
    ['Placement',esc(first.node)+' · '+esc(first.storage)+' · '+esc(first.bridge)],
    ['Remote access',esc(p.remote_access)+(p.management_cidr?' from '+esc(p.management_cidr):'')+(p.rdp?' · RDP with NLA':'')]
  ];
  for(const disk of p.data_disks||[]){
    specs.push(['Data disk','Format '+esc(disk.size)+' GiB as NTFS · '+esc(disk.label)+' · '+(disk.letter?esc(disk.letter)+':':'Automatic drive letter')]);
  }
  if(p.build_login)specs.push(['Guest login',esc(p.build_login.username)+' · '+(p.build_login.shared?esc(p.build_login.name)+' (shared)':'Separate login for this build')]);
  const specifications='<dl class="build-specs">'+specs.map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+value+'</dd></div>').join('')+'</dl>';
  const labSummary=[specs[0][1],specs[1][1],esc(first.storage),esc(first.bridge)];
  if(!withConfirmation && p.build_login?.shared)labSummary.push('Shared login · '+esc(p.build_login.name));
  return '<div class="build-review">'+
    (!withConfirmation?'<p class="lab-machine-specs">'+labSummary.join(' · ')+'</p>':p.machines.length===1?'<h3>'+machine(first)+'</h3>':
      '<details><summary>'+p.machines.length+' machines · '+esc(first.name)+' … '+esc(p.machines.at(-1).name)+'</summary><ul>'+
      p.machines.map(m=>'<li>'+machine(m)+'</li>').join('')+'</ul></details>')+
    (withConfirmation?specifications:'')+
    (p.purpose==='template'?'<p>Generalize, shut down and convert to a reusable template.</p>':'')+
    (tasks?(withConfirmation||p.tasks.length>4?'<details'+(p.tasks.length<=4?' open':'')+'><summary>Software and settings ('+p.tasks.length+')</summary><ol>'+tasks+'</ol></details>':'<ol>'+tasks+'</ol>'):'')+
    '<details><summary>Installation details</summary>'+(withConfirmation?'':specifications)+
    (p.source?'<p>Installer · '+esc(p.source.value)+(p.iso_storage?' · ISO storage '+esc(p.iso_storage):'')+
      (windows&&p.source.kind==='iso'?' · Guest tools '+esc(p.guest_tools):'')+'</p>':'')+
    '<ul><li>Save the verified guest login and connection.</li>'+
    (p.ssh_key_fingerprints?.length?'<li>Workstation SSH keys'+(p.github_username?' · GitHub account '+esc(p.github_username):'')+
      '<ul>'+p.ssh_key_fingerprints.map(key=>'<li><code>'+esc(key)+'</code></li>').join('')+'</ul></li>':'')+
    p.notes.map(n=>'<li>'+esc(n)+'</li>').join('')+'</ul></details>'+
    (withConfirmation?lifetimeReview(p):'')+
    (withConfirmation?wc('confirmed',windows?'Create these machines with the reviewed settings. I am authorised to use this Windows image and accept its licence.':'Create these machines with the reviewed settings.')+
      (p.dangerous?wc('risk_confirmed','I approve '+(risks.length?esc(risks.join(', ')):'the sensitive settings and custom scripts')+'.'):''):'')+'</div>';
}

function focusSimpleStep(){
  $('#simple-steps [aria-current="step"]')?.focus({preventScroll:true});
}

// Editing a choice on the Machine step replaces its dependent fields.
function redrawMachineFields(focusName){
  const area=$('#simple-fields');
  const scroll=area.scrollTop;
  const disclosures=[...area.querySelectorAll('details[id]')].map(el=>[el.id,el.open]);
  drawSimple();
  for(const [id,open] of disclosures){
    const disclosure=document.getElementById(id);
    if(disclosure)disclosure.open=open||(id==='installation-details'&&simpleDraft.os==='windows'&&!simpleDraft.management_cidr);
  }
  area.scrollTop=scroll;
  if(focusName)$('#simple-form').elements.namedItem(focusName)?.focus({preventScroll:true});
}

function machineConfigFields(d,dest){
  const windows=d.os==='windows',clone=d.source_kind==='template';
  const ubuntuIso=!windows&&d.source_kind==='iso';
  function group(title,fields,kind=''){
    return '<fieldset class="config-group '+kind+'"><legend>'+title+'</legend><div class="config-controls">'+fields.join('')+'</div></fieldset>';
  }
  const destination=[ws('node','Proxmox node',simpleOptions.destinations.map(n=>[n.node,n.node]),d.node)];
  if(!windows&&clone&&d.clone_mode==='linked')destination.push('<p class="subtle">The linked copy uses the template’s disk storage.</p>');
  else destination.push(ws('storage',clone&&d.clone_mode==='linked'?'New data disk storage':'VM disk storage',dest.storage_choices.map(s=>[s,s]),d.storage));
  if(!clone)destination.push(ws('bridge','Network bridge',dest.bridges.map(b=>[b,b]),d.bridge));
  const hardware=[
    wf('cores','CPU cores',d.cores,'number','min="1" max="128" required'),
    wf('memory_gb','Memory (GiB)',d.memory_gb,'number','min="'+(windows?4:ubuntuIso?3:1)+'" max="1024" required')
  ];
  if(!clone)hardware.push(wf('disk','System disk (GiB)',d.disk,'number','min="'+(windows?64:ubuntuIso?16:8)+'" max="4096" required'));
  const media=[ws('iso_storage','Setup media storage',dest.iso_storages.map(s=>[s,s]),d.iso_storage)];
  const missingTools=windows&&!clone&&!dest.driver_isos.length;
  if(missingTools)media.push('<p role="alert">This node needs a VirtIO guest tools ISO. Choose a different node or <a href="/#media" target="_blank" rel="noopener">check the ISO library</a>, then reopen the wizard.</p>');
  else if(windows&&!clone)media.push(ws('agent_iso','Guest tools ISO',dest.driver_isos.map(s=>[s,s.split('/').pop()]),d.agent_iso));
  const guest=windows?group('Windows guest',[
    wf('management_cidr','Allow WinRM from (CIDR)',d.management_cidr,'text','required'),
    ws('locale','Language and keyboard',[['en-GB','English (UK)'],['en-US','English (US)'],['de-DE','German'],['fr-FR','French'],['es-ES','Spanish']],d.locale),
    ws('timezone','Time zone',[['GMT Standard Time','London'],['UTC','UTC'],['W. Europe Standard Time','Central Europe'],['Eastern Standard Time','US Eastern'],['Pacific Standard Time','US Pacific']],d.timezone)
  ]):'';
  return '<details id="placement-details"><summary>Placement and hardware <small class="config-preview" id="placement-preview"></small></summary>'+
    '<div class="config-body">'+group('Destination',destination)+group('Hardware',hardware,'hardware-group')+'</div></details>'+
    '<details id="installation-details" '+(missingTools||windows&&!d.management_cidr?'open':'')+'><summary>Installation settings</summary>'+
    '<div class="config-body">'+group('Setup media',media,'media-group')+guest+'</div></details>';
}

function setBuildBusy(busy,quick=false){
  const next=$('#simple-next'), shortcut=$('#simple-quick');
  setButtonBusy(quick?shortcut:next,busy);
  const other=quick?next:shortcut;
  other.disabled=busy;
  other.removeAttribute('aria-busy');
  $('#simple-back').disabled=busy;
  $('#simple-steps').inert=busy;
}

function drawSimple(){
  const d=simpleDraft;if(!d)return;
  $('#simple-title').textContent=simpleStep===2?'Review build':(d.os==='windows'?'Windows Server':linuxNames[d.os])+(d.purpose==='template'?' template':' VM setup');
  const steps=['Machine','Software & scripts','Review'].map((label,index)=>{
    if(index>=simpleStep)return label;
    const button=document.createElement('button');
    button.type='button';
    button.dataset.editStep=index;
    if(index===1&&!softwareVisited)button.className='skipped';
    button.textContent=label;
    return button;
  });
  renderWizardSteps($('#simple-steps'),simpleStep,steps);
  $('#simple-back').hidden=simpleStep===0;
  $('#simple-quick').hidden=simpleStep!==0||softwareVisited;
  $('#simple-next').textContent=simpleStep===2?'Create '+simplePlan.machines.length+(d.purpose==='template'?' template':' machine'+(simplePlan.machines.length===1?'':'s')):simpleStep===1?'Review build':'Software & scripts';
  let html='';
  if(simpleStep===0){
    const dest=simpleOptions.destinations.find(n=>n.node===d.node);
    html='<div class="machine-setup"><section aria-labelledby="machine-basics"><h3 id="machine-basics">Machine details</h3>'+
      ws('purpose','Build type',[['vm','Working VM'],['template','Reusable template']],d.purpose)+
      '<div class="machine-name-count">'+wf('name','Machine name',d.name,'text','required maxlength="12" pattern="[A-Za-z][A-Za-z0-9\\-]{0,11}"')+
      (d.purpose==='vm'?wf('count','Quantity',d.count,'number','required min="1" max="20"'):'')+'</div><small id="batch-names" hidden></small>'+
      lifetimeFields(d)+
      '</section><section aria-labelledby="machine-source"><h3 id="machine-source">Installation source</h3>'+
      (d.os==='windows'?windowsSourceFields(d):
        linuxSourceFields(d,dest))+'</section>';
    html+='</div><section class="machine-access" aria-labelledby="machine-access-heading"><h3 id="machine-access-heading">Guest login</h3><div class="machine-access-fields">'+
      buildLoginChoice(d.os,simpleOptions.build_defaults,d.build_credential_id)+
      (d.os==='windows'?wf('password','Administrator password',d.password,'password','required minlength="12" maxlength="128" autocomplete="new-password" placeholder="At least 12 characters"'):
        wf('username','SSH login name',d.username,'text','required pattern="[a-z_][a-z0-9_\\-]{0,31}"')+
        wf('github_username','GitHub username for SSH keys (optional)',d.github_username||'','text','maxlength="39" autocomplete="off"')+
        wf('ssh_public_key','Paste an SSH public key (optional)',d.ssh_public_key||'','text','maxlength="8192" placeholder="ssh-ed25519 …"')+
        (d.purpose==='vm'?wc('ubuntu_password_enabled','Allow password sign-in',d.ubuntu_password_enabled)+
          (d.ubuntu_password_enabled?wf('ubuntu_password',(linuxNames[d.os])+' login password',d.ubuntu_password||'','password',
            'required minlength="12" maxlength="128" autocomplete="new-password"'):''):''))+
      '</div></section>';
    html+='<div class="machine-options">'+machineConfigFields(d,dest)+(d.os==='windows'?dataDiskFields(d):'')+'</div>';
  }else if(simpleStep===1)html=softwareFields(d);
  else html=buildReview(simplePlan,d.os==='windows');
  guidedHelp.close();
  $('#simple-fields').innerHTML=html;
  guidedHelp.attach(d);
  $('#simple-fields').scrollTop=0;
  if(simpleStep===1)bindSoftware($('#simple-fields'),d);
  if(simpleStep===2){
    for(const input of $('#simple-fields').querySelectorAll('[type=checkbox]'))input.required=true;
    const save=document.createElement('button');save.type='button';save.textContent='Save this build';
    save.onclick=()=>saveGuidedRecipe({plan_id:simplePlan.id},d.name);
    const actions=document.createElement('div');actions.className='review-actions';
    actions.append(save,reviewedLabExport(simplePlan));
    $('#simple-fields .build-review').append(actions);
  }
  if(simpleStep===0){
    const fields=$('#simple-form').elements;
    bindBuildLogin($('#simple-fields'));
    const updatePlacementPreview=()=>{
      const values=[fields.node.value,fields.bridge?.value,fields.cores.value&&fields.cores.value+' vCPU',
        fields.memory_gb.value&&fields.memory_gb.value+' GiB RAM',fields.disk?.value&&fields.disk.value+' GiB disk'];
      $('#placement-preview').textContent=values.filter(Boolean).join(' · ');
    };
    for(const field of [fields.cores,fields.memory_gb,fields.bridge,fields.disk])field?.addEventListener('input',updatePlacementPreview);
    updatePlacementPreview();
    if(fields.count){
      const preview=$('#batch-names');
      fields.lifetime.onchange=fields.expiry.onchange=()=>updateLifetime(fields,fields.count.valueAsNumber);
      const updateNames=()=>{
        const count=fields.count.valueAsNumber,name=fields.name.value;
        updateLifetime(fields,count);
        preview.hidden=!(name && fields.count.validity.valid && count>1);
        preview.textContent=preview.hidden?'':name+'-01 … '+name+'-'+String(count).padStart(2,'0');
      };
      fields.count.oninput=fields.name.oninput=updateNames;
      updateNames();
    }
    if(d.os==='windows')bindWindowsFields(d);
    if(fields.ubuntu_password_enabled)fields.ubuntu_password_enabled.onchange=()=>{
      collectSimple();
      if(!d.ubuntu_password_enabled)delete d.ubuntu_password;
      redrawMachineFields('ubuntu_password_enabled');
      if(d.ubuntu_password_enabled)$('#simple-form').elements.ubuntu_password.focus();
    };
    if(d.source_kind==='template')$('#simple-form').elements.node.disabled=true;
    const driver=$('#simple-form [name=agent_iso]');if(driver)driver.onchange=()=>{collectSimple();d.agent_manual=true};
    const changes=['purpose','node','source','clone_mode',...(d.os!=='windows'?['source_kind','template_id']:[])];
    for(const name of changes){const field=$(`#simple-form [name=${name}]`);if(field)field.onchange=async()=>{
      collectSimple();if(name==='purpose'&&d.purpose==='template'){
        d.count=1;if(d.source_kind==='template')d.source_kind='iso';
        delete d.lifetime;delete d.expiry;
        delete d.ubuntu_password;delete d.ubuntu_password_enabled;
      }
      if(name==='source_kind'&&d.source_kind==='iso'){d.profile=linuxProfiles[d.os];d.memory_gb=Math.max(4,d.memory_gb);d.disk=Math.max(16,d.disk)}
      if(d.os!=='windows'&&d.source_kind==='template'){
        const templates=simpleOptions[d.os+'_templates']||[];
        const selected=templates.find(t=>t.vmid===Number(d.template_id))||templates[0];
        if(selected&&selected.node!==d.node){
          const dest=simpleOptions.destinations.find(n=>n.node===selected.node);
          if(dest)for(const k of ['node','storage','iso_storage','bridge'])d[k]=dest[k];
        }
      }
      if(name==='node'){const dest=simpleOptions.destinations.find(n=>n.node===d.node);for(const k of ['storage','iso_storage','bridge','management_cidr','agent_iso'])d[k]=dest[k];d.agent_manual=false;d.scope_edited=false;d.source='';}
      if(name==='node'||name==='source'){d.editions=[];delete d.edition;}redrawMachineFields(name);if(d.os==='windows'&&(!d.edition||name!=='purpose'))await loadEditions();
    }}
  }
}

async function openTemplateClone(vmid){
  const src=state.resources.find(r=>r.type==='qemu'&&r.template&&r.vmid===Number(vmid));
  if(!src)return notice('Refresh to see available templates.');
  const fromView=view;
  const hint=await api('simple/software',{targets:[{node:src.node,vmid:src.vmid}]});
  if(view!==fromView)return;
  if(hint.platforms[machineKey(src)]==='windows')await openSimple('windows','vm','',src);
  else if(hint.rocky_templates?.includes(machineKey(src)))await openSimple('rocky','vm','',src);
  else if(hint.debian_templates?.includes(machineKey(src)))await openSimple('debian','vm','',src);
  else if(hint.ubuntu_templates?.includes(machineKey(src)))await openSimple('ubuntu','vm','',src);
  else{
    const inventory=state.details?state:await api('state');
    if(view!==fromView)return;
    if(!inventory.resources.some(r=>r.type==='qemu'&&r.template&&machineKey(r)===machineKey(src)))throw Error('The source template changed. Refresh the inventory.');
    state=inventory;openAction('clone',src.vmid,'',src.node);
  }
}

document.addEventListener('click',async e=>{
  const button=e.target.closest('button');if(!button)return;
  try{
    if(button.dataset.cloneTemplate)await withBusyButton(button,()=>openTemplateClone(button.dataset.cloneTemplate));
    else if(button.dataset.simple==='apply'){
      const targets=button.dataset.id?mgGuests().filter(g=>g.vmid===Number(button.dataset.id)):
        button.id==='run-selected'?mgGuests().filter(g=>machineFilters.selected.has(machineKey(g))):[];
      if(button.dataset.id&&!targets.length)return notice('This machine is no longer in the inventory. Refresh to see available machines.');
      await openScriptRun(targets);
    }
    else if(button.dataset.simple){
      await withBusyButton(button,()=>openSimple(button.dataset.simple,button.dataset.purpose||'vm',button.dataset.filename||''));
    }
    if(button.dataset.simpleTask)await openScriptRun([],button.dataset.simpleTask);
  }catch(err){notice(err.message)}
});
$('#simple-close').onclick=()=>$('#simple-dialog').close();
$('#simple-dialog').addEventListener('close',()=>{
  if($('#simple-dialog').open)return;
  reviewProgress('');$('#simple-retry-iso').hidden=true;
  simpleBusy=false;simpleDraft=null;simplePlan=null;
  $('#simple-fields').replaceChildren();$('#simple-error').textContent='';
});
function editBuildStep(step){
  if(simpleBusy||!simpleDraft||step>=simpleStep)return;
  if(simpleStep===1)collectSimple();
  simplePlan=null;
  simpleStep=step;
  if(step===1)softwareVisited=true;
  $('#simple-error').textContent='';
  drawSimple();focusSimpleStep();
}
$('#simple-back').onclick=()=>editBuildStep(simpleStep===2?simpleReviewFrom:0);
$('#simple-steps').onclick=event=>{
  const button=event.target.closest('[data-edit-step]');
  if(button)editBuildStep(Number(button.dataset.editStep));
};
$('#simple-retry-iso').onclick=()=>loadEditions();
function reviewProgress(message){
  const el=$('#simple-progress');el.hidden=!message;el.textContent=message;
}
async function reviewBuild(draft){
  const settings={...draft,packages:enabledPackageText(draft),memory:Number(draft.memory_gb)*1024,tasks:selectedSoftware(draft)};
  delete settings.scriptSteps;
  delete settings.software_section;
  if(draft.purpose==='vm'&&Number(draft.count)===1&&draft.lifetime){
    settings.temporary={hours:Number(draft.lifetime),action:draft.expiry||'shutdown'};
  }
  for(const key of ['lifetime','expiry','temporary_confirmed','delete_name'])delete settings[key];
  if(settings.build_credential_id){delete settings.password;delete settings.username}
  if(draft.os==='ubuntu'&&draft.source_kind!=='cloud')delete settings.profile;
  if(draft.os!=='ubuntu'||draft.source_kind!=='iso')delete settings.ubuntu_install_source;
  delete settings.ubuntu_password_enabled;
  if(!draft.ubuntu_password_enabled)delete settings.ubuntu_password;
  if(draft.os!=='ubuntu'&&settings.ubuntu_password){settings.linux_password=settings.ubuntu_password;delete settings.ubuntu_password}
  return requestBuildReview(settings,()=>simpleDraft===draft,reviewProgress);
}
async function requestBuildReview(settings,active,progress){
  progress('Checking storage and build settings…');
  const ticket=await api('simple/plan',settings,{Prefer:'respond-async'});
  if(!ticket.review_id)return ticket;
  const stages={inventory:'Checking available storage and machine IDs…',editions:'Checking the selected Windows edition…',drivers:'Checking guest drivers and installer integrity…',
    rocky_media:'Checking the Rocky Linux installer ISO...',debian_media:'Checking the Debian installer ISO...',ubuntu_media:'Checking the Ubuntu Server ISO…',github_keys:'Reading public SSH keys from GitHub…'};
  let failures=0;
  while(active()){
    let result;
    try{result=await api('simple/reviews/'+encodeURIComponent(ticket.review_id));failures=0}
    catch(error){
      if(!error.transport||++failures>5)throw Error(error.message+' · Review '+ticket.request_id);
      if(active())progress('Reconnecting to your build review…');
    }
    if(!active())return;
    if(result?.state==='ready')return result.plan;
    if(result?.state==='failed')throw Error(result.error+' · Request '+result.request_id);
    if(result)progress(stages[result.stage]||'Preparing your build review…');
    await new Promise(resolve=>setTimeout(resolve,failures?1500:700));
  }
}
function checkMachineStep(draft){
  if(draft.os==='windows'){
    if(draft.source_kind==='template'&&!draft.generalized)throw Error('Confirm the source template has been prepared.');
    if(draft.source_kind!=='template'&&!draft.edition)throw Error('Choose a readable Windows Server ISO and edition.');
    if(draft.source_kind!=='template'&&!draft.agent_iso){
      $('#installation-details').open=true;
      throw Error('Add a trusted VirtIO guest tools ISO to this node or choose another node.');
    }
  }else if(draft.source_kind==='iso'&&!draft.source){
    if(draft.os==='ubuntu')throw Error('Choose an Ubuntu Server LTS ISO or the cloud image.');
    throw Error('Choose a '+linuxNames[draft.os]+' installer ISO.');
  }
}

async function advanceBuild(quick=false){
  if(simpleBusy||$('#simple-next').disabled||!simpleDraft)return;
  if(quick&&(simpleStep!==0||softwareVisited||!$('#simple-form').reportValidity()))return;
  const draft=simpleDraft;
  simpleBusy=true;
  setBuildBusy(true,quick);
  $('#simple-error').textContent='';
  try{
    if(simpleStep===2){
      const fields=$('#simple-form').elements;
      if(!fields.confirmed.checked)throw Error('Confirm the machines and software before creating.');
      $('#simple-fields').inert=true;
      const confirmation={plan_id:simplePlan.id,confirmed:true,risk_confirmed:!!fields.risk_confirmed?.checked};
      if(simplePlan.temporary){
        if(!fields.temporary_confirmed.checked)throw Error('Approve the timer before creating.');
        confirmation.temporary_confirmed=true;
        if(simplePlan.temporary.action==='delete'){
          if(fields.delete_name.value!==simplePlan.machines[0].name)throw Error('Type the exact VM name to approve deletion.');
          confirmation.delete_name=fields.delete_name.value;
        }
      }
      const result=await api('simple/run',confirmation);
      submittedBuilds(result.jobs);
      if(simpleDraft===draft)$('#simple-dialog').close();
      await refresh();
      return;
    }
    collectSimple();
    if(simpleStep===0){
      checkMachineStep(draft);
      if(!quick){
        softwareVisited=true;
        simpleStep=1;drawSimple();
        return;
      }
    }
    if(!supportsDomainBuild(draft)&&draft.scriptSteps.some(step=>isDomainChange(step.ref.id))){
      $('#simple-fields [data-section=scripts]').click();
      throw Error(domainBuildWarning);
    }
    $('#simple-fields').inert=true;
    const plan=await reviewBuild(draft);
    if(simpleDraft!==draft)return;
    simplePlan=plan;
    simpleReviewFrom=simpleStep;
    simpleStep=2;drawSimple();
  }catch(err){
    if(simpleDraft===draft)$('#simple-error').textContent=err.message;
  }finally{
    if(simpleDraft===draft){
      simpleBusy=false;
      reviewProgress('');$('#simple-fields').inert=false;
      setBuildBusy(false,quick);
      if(!$('#simple-error').textContent)focusSimpleStep();
    }
  }
}
$('#simple-quick').onclick=()=>advanceBuild(true);
$('#simple-form').onsubmit=event=>{
  event.preventDefault();
  return advanceBuild();
};
