const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

function assertWorkspaceLink(shell,link){
  const route=link.hash.slice(1);
  if(route.includes('/')){
    assert.ok(['labs/blueprints','labs/runs'].includes(route),link.href);
    assert.ok(shell.querySelector('#workspace-nav [data-view=labs]'));
  }else assert.ok(shell.querySelector('#workspace-nav [data-view="'+route+'"]'),link.href);
}

test('Help is above API documentation and its topic and workspace links resolve',()=>{
  const dashboard=new JSDOM(fs.readFileSync('static/index.html','utf8'));
  const help=new JSDOM(fs.readFileSync('static/help.html','utf8'),{url:'https://dashboard.test/help'});
  try{
    const shell=dashboard.window.document, guide=help.window.document;
    const link=shell.querySelector('.aside-bottom a[href="/help"]');
    assert.equal(link.nextElementSibling.getAttribute('href'),'/api/docs');
    assert.equal(link.target,'_blank');
    const topics=[...guide.querySelectorAll('.guide-index a')].map(a=>a.hash.slice(1));
    assert.deepEqual(topics,[...guide.querySelectorAll('article[id]')].map(el=>el.id));
    for(const a of guide.querySelectorAll('a[href^="/#"]')){
      assertWorkspaceLink(shell,a);
    }
  }finally{dashboard.window.close();help.window.close()}
});

test('manual lab tests link to real screens and save only local checkmarks',()=>{
  const help=new JSDOM(fs.readFileSync('static/help.html','utf8'));
  const dashboard=new JSDOM(fs.readFileSync('static/index.html','utf8'));
  const {window:w}=new JSDOM(fs.readFileSync('static/manual-tests.html','utf8'),{
    url:'https://dashboard.test/static/manual-tests.html',runScripts:'outside-only'
  });
  try{
    const doc=w.document;
    assert.ok(help.window.document.querySelector('a[href="'+w.location.pathname+'"]'));
    for(const link of doc.querySelectorAll('a[href^="/#"]')){
      assertWorkspaceLink(dashboard.window.document,link);
      assert.equal(link.target,'_blank');
    }
    assert.equal(doc.querySelectorAll('.result input').length,10);
    assert.equal(doc.querySelectorAll('#edge input').length,10);
    const ids=[...doc.querySelectorAll('input')].map(box=>box.id);
    assert.equal(new Set(ids).size,ids.length);
    const key='proxmate.manual-tests.v1';
    w.localStorage.setItem(key,JSON.stringify([ids[0]]));
    w.eval(fs.readFileSync('static/manual-tests.js','utf8'));
    const progress=doc.querySelector('progress');
    assert.equal(progress.value,1);
    assert.equal(doc.querySelector('#resume').hash,'#'+ids[1]);
    doc.getElementById(ids[1]).click();
    assert.deepEqual(JSON.parse(w.localStorage.getItem(key)),ids.slice(0,2));
    w.confirm=()=>false;
    doc.querySelector('#reset').click();
    assert.equal(progress.value,2);
    w.confirm=()=>true;
    doc.querySelector('#reset').click();
    assert.equal(progress.value,0);
    assert.equal(w.localStorage.getItem(key),null);
  }finally{w.close();help.window.close();dashboard.window.close()}
});

test('the API reference links to each topic in reading order and tracks the selected section',()=>{
  const {window:w}=new JSDOM(fs.readFileSync('static/api.html','utf8'),{
    url:'https://dashboard.test/api/docs#domain-labs',runScripts:'outside-only'
  });
  try{
    const doc=w.document;
    const topics=[...doc.querySelectorAll('.guide-index a')].map(a=>a.hash.slice(1));
    assert.deepEqual(topics,[...doc.querySelectorAll('article[id]')].map(a=>a.id));
    assert.equal(new Set(topics).size,topics.length);
    assert.ok(doc.querySelector('head script[src="/static/theme.js"]'));
    assert.equal(doc.querySelector('main a[href="/static/llms.txt"]').pathname,'/static/llms.txt');
    w.matchMedia=()=>({matches:true,addEventListener(){}});
    w.eval(fs.readFileSync('static/help.js','utf8'));
    const index=doc.querySelector('.guide-index details');
    assert.equal(index.open,false);
    assert.equal(index.querySelector('[aria-current=location]').hash,'#domain-labs');
    index.open=true;
    const first=index.querySelector('a');
    first.click();
    assert.equal(index.open,false);
    w.location.hash=first.hash;
    w.dispatchEvent(new w.HashChangeEvent('hashchange'));
    assert.equal(index.querySelector('[aria-current=location]'),first);
  }finally{w.close()}
});

test('sidebar stays distinct from the workspace and its navigation stays legible in both themes',()=>{
  const {window:w}=new JSDOM(fs.readFileSync('static/index.html','utf8'));
  const doc=w.document;
  function luminance(rgb){
    const channels=rgb.match(/^rgb\((\d+), (\d+), (\d+)\)$/);
    assert.ok(channels,'Expected an opaque sRGB colour, got '+rgb);
    const [r,g,b]=channels.slice(1).map(value=>{
      const v=Number(value)/255;
      return v<=0.04045 ? v/12.92 : ((v+0.055)/1.055)**2.4;
    });
    return 0.2126*r+0.7152*g+0.0722*b;
  }
  function check(first,second,minimum,label){
    const a=luminance(first), b=luminance(second);
    const ratio=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
    assert.ok(ratio>=minimum,doc.documentElement.dataset.theme+' '+label+' contrast '+ratio.toFixed(2));
  }
  function background(element){
    for(let node=element;node;node=node.parentElement){
      const colour=w.getComputedStyle(node).backgroundColor;
      if(colour!=='rgba(0, 0, 0, 0)' && colour!=='transparent') return colour;
    }
    throw new Error('No opaque background for '+element.tagName);
  }
  try{
    for(const link of doc.querySelectorAll('link[rel=stylesheet]')){
      const style=doc.createElement('style');
      style.textContent=fs.readFileSync('.'+link.getAttribute('href'),'utf8');
      link.replaceWith(style);
    }
    doc.querySelector('button[data-view=machines]').classList.add('active');
    for(const theme of ['light','dark']){
      doc.documentElement.dataset.theme=theme;
      const rail=doc.querySelector('.workspace-rail'), canvas=background(doc.querySelector('main'));
      check(background(rail),canvas,theme==='light'?7:2,'sidebar/workspace');
      for(const selector of ['.brand','.nav-section-label','button[data-view=jobs]','button.active','.advanced-nav summary','.advanced-nav button','.aside-bottom a','#logout']){
        const el=rail.querySelector(selector);
        check(w.getComputedStyle(el).color,background(el),4.5,selector);
      }
      const icon=rail.querySelector('button.active .bi');
      check(w.getComputedStyle(icon).color,background(icon),3,'current page icon');
    }
  }finally{w.close()}
});

test('appearance defaults to dark, remembers System and synchronizes explicit choices across tabs',()=>{
  const dom=new JSDOM(fs.readFileSync('static/index.html','utf8'),{url:'https://dashboard.test',runScripts:'outside-only'});
  const w=dom.window, root=w.document.documentElement, picker=w.document.querySelector('#appearance');
  const device=new w.EventTarget();
  device.matches=false;
  w.matchMedia=()=>device;
  const choose=mode=>{picker.value=mode;picker.dispatchEvent(new w.Event('change',{bubbles:true}))};
  try{
    w.eval(fs.readFileSync('static/theme.js','utf8'));
    assert.equal(root.dataset.theme,'dark');assert.equal(picker.value,'dark');
    assert.equal(w.localStorage.length,0);
    choose('light');
    device.dispatchEvent(new w.Event('change'));
    assert.equal(root.dataset.theme,'light');assert.equal(w.localStorage.getItem('proxmate.appearance'),'light');
    w.dispatchEvent(new w.StorageEvent('storage',{key:'proxmate.appearance',newValue:'dark'}));
    assert.equal(root.dataset.theme,'dark');assert.equal(picker.value,'dark');
    choose('system');device.matches=false;device.dispatchEvent(new w.Event('change'));
    assert.equal(root.dataset.theme,'light');assert.equal(w.localStorage.getItem('proxmate.appearance'),'system');
    device.matches=true;device.dispatchEvent(new w.Event('change'));
    assert.equal(root.dataset.theme,'dark');
    device.matches=false;device.dispatchEvent(new w.Event('change'));
    assert.equal(root.dataset.theme,'light');
    w.dispatchEvent(new w.StorageEvent('storage',{key:null,newValue:null}));
    assert.equal(root.dataset.theme,'dark');assert.equal(picker.value,'dark');
  }finally{w.close()}
});

test('appearance resolves before the body exists and works with unavailable storage',async()=>{
  const script=fs.readFileSync('static/theme.js','utf8');
  const html='<head><script>'+script+';window.firstTheme=document.documentElement.dataset.theme;</script></head>'+
    '<body><label><span class="appearance-icon"></span><select id="appearance"><option>system</option><option>light</option><option>dark</option></select></label></body>';
  for(const stored of ['blocked',null,'system','light','dark','invalid']){
    const dom=new JSDOM(html,{url:'https://dashboard.test',runScripts:'dangerously',beforeParse(w){
      if(stored==='blocked')Object.defineProperty(w,'localStorage',{get(){throw new Error('unavailable')}});
      else if(stored)w.localStorage.setItem('proxmate.appearance',stored);
    }});
    const w=dom.window, picker=w.document.querySelector('select');
    try{
      await new Promise(resolve=>w.document.addEventListener('DOMContentLoaded',resolve,{once:true}));
      assert.equal(w.firstTheme,['system','light'].includes(stored)?'light':'dark');
      assert.equal(picker.value,['system','light'].includes(stored)?stored:'dark');
      picker.value='light';picker.dispatchEvent(new w.Event('change',{bubbles:true}));
      assert.equal(w.document.documentElement.dataset.theme,'light');
    }finally{w.close()}
  }
});

test('the script editor mounts its gutter and language styles with the document nonce',async()=>{
  const {outputFiles}=await require('esbuild').build({
    entryPoints:['editor/code.mjs'],bundle:true,format:'iife',globalName:'codeEditor',write:false
  });
  const dom=new JSDOM('<link rel="stylesheet" nonce="page-specific"><div id="host"></div><textarea>Get-Date</textarea>',
    {runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;
  try{
    w.eval(outputFiles[0].text);
    const editor=w.codeEditor.mount(w.document.querySelector('#host'),w.document.querySelector('textarea'),'powershell',()=>{});
    try{
      editor.language('ansible');
      const styles=[...w.document.head.querySelectorAll('style')];
      assert.ok(styles.length && styles.every(style=>style.nonce==='page-specific'));
      assert.ok(w.document.querySelector('.cm-lineNumbers'));
    }finally{editor.destroy()}
  }finally{w.close()}
});

test('existing VMs ask for a missing login and show only the selected script inputs',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    w.document.querySelector('[data-simple="apply"]').click();await f.settle();
    const form=w.document.querySelector('#manage-form');
    assert.ok(form.querySelector('#manage-submit').disabled);
    form.querySelector('[name=target]').click();
    assert.ok(!form.querySelector('#manage-submit').disabled);
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(form.elements.packages,undefined);assert.equal(form.elements.chocolatey,undefined);
    form.elements.script.value='install-chocolatey';form.elements.script.dispatchEvent(new w.Event('change'));
    form.querySelector('[data-add-script]').click();
    form.elements.guest_username.value='Administrator';form.elements.guest_password.value='Test-Login#123';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const payload=f.calls.find(c=>c[0]==='/api/simple/existing-plan')[1];
    assert.deepEqual(payload.targets,[{node:'pve',vmid:201}]);
    assert.deepEqual(payload.tasks,[{id:'install-chocolatey',params:{}}]);
    assert.equal(payload.credential.username,'Administrator');
    assert.match(w.document.querySelector('#manage-title').textContent,/Review/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Maintenance hides only routine findings until the chosen expiry on this server',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const vm={node:'pve',vmid:201,name:'Test VM'};
    const findings=['review','info','unknown','urgent'].map(level=>({...vm,level,category:'access',title:'Check '+level,detail:'Test'}));
    const area=doc.createElement('div');doc.body.append(area);
    w.saveGuestPreference(vm,{until:Date.now()+3600000});
    w.showHealth(area,{machines:[vm],storage:[],backups:{},counts:{urgent:1,review:1,unknown:1,info:1},findings});
    assert.equal(area.querySelectorAll('.health-item').length,2);
    assert.ok(area.querySelector('.is-urgent.health-item')&&area.querySelector('.is-unknown.health-item'));
    area.querySelector('[data-health-quiet]').click();
    assert.equal(area.querySelectorAll('.health-item').length,4);
    area.querySelector('[data-health-quiet]').click();
    w.saveGuestPreference(vm,{until:Date.now()-1});
    area.refreshMaintenance();
    assert.equal(area.querySelectorAll('.health-item').length,4);
    assert.equal(area.querySelector('[data-health-quiet]'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Home and Inventory share scoped favourites and only show recent sessions for matching machines',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/timers')return {ok:true,json:async()=>[{enabled:true,label:'Lab timer',due:100}]};
    if(url==='/api/simple/labs/packs')return {ok:true,json:async()=>[{id:'one',name:'Trial lab',machine_count:2,created:100}]};
    return original(url,opts);
  };
  try{
    await click('[data-star=machine]');
    await click('[data-machine-status=favourites]');
    assert.equal($('.machine-link').textContent.trim(),'Test VM');
    await click('nav [data-view=labs]');
    await click('[data-star=pack]');
    await click('nav [data-view=home]');
    assert.match($('#content').textContent,/Trial lab/);
    assert.match($('#home-timers').textContent,/Lab timer/);
    assert.equal($('#home-start').checked,false);
    await click('#home-start');
    assert.equal(w.eval("preference('preferences').startHome"),true);
    assert.equal(w.eval("localWorkspace.read('other','preferences').startHome"),undefined);
    assert.equal(w.eval("Object.keys(localWorkspace.read('other','machines')).length"),0);
    w.eval("localWorkspace.connected(serverInfo.id,{...mgGuests()[0],password:'never-store',host:'192.0.2.123'},'ssh');renderHome()");
    assert.ok($('[data-forget-recent]'));
    const saved=w.localStorage.getItem('proxmate.workspace.v1.selected-server.recent');
    assert.ok(saved.includes('ssh')&&!saved.includes('never-store')&&!saved.includes('192.0.2.123'));
    w.eval("mgGuests()[0].name='Replacement';renderHome()");
    assert.equal($('[data-forget-recent]'),null);
    assert.equal($('[data-star=machine]').getAttribute('aria-pressed'),'false');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('global search handles keyboard selection and does not intercept typing or open dialogs',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  const $=s=>doc.querySelector(s);
  const key=(target,name,flags)=>target.dispatchEvent(new w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true,...flags}));
  try{
    key($('#machine-search'),'/');
    assert.equal($('#quick-search').open,false);
    key(doc.body,'k',{ctrlKey:true});
    const input=$('#quick-search input');
    assert.equal(doc.activeElement,input);
    key(input,'ArrowDown');assert.equal(input.getAttribute('aria-activedescendant'),'quick-1');
    input.value='201';input.dispatchEvent(new w.Event('input'));
    assert.match($('#quick-results [aria-selected=true]').textContent,/Test VM/);
    key(input,'Escape');assert.equal($('#quick-search').open,false);
    key(doc.body,'/');
    input.value='Create machine';input.dispatchEvent(new w.Event('input'));
    key(input,'Enter');await f.settle();
    assert.equal(w.location.hash,'#create');
    $('#manage-dialog').showModal();
    key(doc.body,'k',{metaKey:true});
    assert.equal($('#quick-search').open,false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('notification centre marks terminal results as read without retaining a job log',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    w.eval("jobs=[{id:'private',display_name:'Failed setup',created:100,updated:101,status:'failed',log:'private log'}];updateInbox()");
    assert.equal(doc.querySelector('#open-inbox span').hidden,false);
    doc.querySelector('#open-inbox').click();
    assert.match(doc.querySelector('#inbox-items').textContent,/Failed setup/);
    doc.querySelector('[data-read-inbox]').click();
    assert.equal(doc.querySelector('#open-inbox span').hidden,true);
    const saved=w.localStorage.getItem('proxmate.workspace.v1.selected-server.preferences');
    assert.ok(saved&&!saved.includes('private'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Create similar uses valid hardware minimums and keeps a separate guided review',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const target={node:'pve',vmid:201,identity:'current'};
  w.fetch=async(url,opts)=>{
    const ok=value=>({ok:true,json:async()=>value});
    if(url==='/api/simple/machine')return ok({...target,name:'Windows guest',hardware:{drives:[],tags:[],networks:[],boot_order:[],optical_slots:[],disk_slots:[]},
      status:'stopped',jobs:[],logins:[],connection:{},addresses:[],platform:'windows'});
    if(url==='/api/simple/machine/backup')return ok({latest:null,coverage:{}});
    if(url==='/api/simple/machine/build-source'){
      assert.deepEqual(JSON.parse(opts.body),target);
      return ok({sizing:{cores:3,memory:2048,disk:24},original:{os:'windows',purpose:'vm',edition:'Standard',password_login:true},job_id:'source'});
    }
    return original(url,opts);
  };
  try{
    await click('.machine-link');
    await click('[data-vm-section=hardware]');
    await click('[data-vm-action=similar]');
    await click('#manage-submit');
    assert.equal($('#simple-fields [name=cores]').value,'3');
    assert.equal($('#simple-fields [name=memory_gb]').value,'4');
    assert.equal($('#simple-fields [name=disk]').value,'64');
    assert.equal($('#simple-fields [name=password]').value,'');
    await click('#simple-close');
    await click('[data-vm-action=similar]');
    $('#manage-fields [name=basis]').value='original';
    await click('#manage-submit');
    assert.equal($('#manage-title').textContent,'Create another VM');
    assert.equal($('#manage-fields [name=password]').value,'');
    assert.equal(f.calls.some(([url])=>url==='/api/simple/run'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Troubleshoot keeps service checks optional and discards old results when switching tabs',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const target={node:'pve',vmid:201,identity:'original'},probes=[];
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  let finish;
  const ok=value=>({ok:true,json:async()=>value});
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/machine')return ok({...target,name:'Web',hardware:{networks:[]},status:'running',jobs:[],
      logins:[],connection:{},addresses:[{host:'192.0.2.21'}],agent_status:'responding',platform:'linux'});
    if(url==='/api/simple/machine/backup')return ok({latest:null,coverage:{status:'complete'}});
    if(url==='/api/simple/machine/troubleshoot'){
      const request=JSON.parse(opts.body);
      probes.push(request);
      if(request.check_access)await new Promise(resolve=>{finish=resolve});
      return ok({checked_at:100,can_check_access:true,checks:[
        {status:'ok',title:'Power',detail:'Running'},
        {status:'attention',title:'Check <guest>',detail:'Look here',action:'overview'}]});
    }
    if(url==='/api/jobs/failed-example')return ok({id:'failed-example',status:'failed',log:'error',
      guidance:{title:'Check storage',next_step:'Inspect <disk>.'}});
    return original(url,opts);
  };
  try{
    await click('.machine-link');
    assert.equal(probes.length,0);
    await click('[data-vm-section=troubleshoot]');
    assert.deepEqual(probes,[{...target,check_access:false}]);
    assert.match($('.check-line').textContent,/Check <guest>/);
    assert.equal($('.check-line guest'),null);
    await click('[data-check-access]');
    assert.deepEqual(probes[1],{...target,check_access:true});
    await click('[data-vm-section=overview]');
    finish();await f.settle();
    assert.equal($('.check-line'),null);
    w.eval('openJobLog("failed-example")');await f.settle();
    assert.match($('.job-guidance').textContent,/Check storage.*<disk>/);
    assert.equal($('.job-guidance disk'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab blueprints filter by footprint and open an editable copy with the original settings',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const small={id:'web',category:'Web & data',summary:'First project',guidance:'Try it out',
    design:{name:'Web server',machines:[{key:'node01',os:'ubuntu',source:{kind:'cloud'},after:[],
      settings:{cores:1,memory:1024,disk:16},tasks:[{id:'linux-package',params:{package:'nginx'}}]}]}};
  const big=structuredClone(small);big.id='large';big.design.machines[0].settings.memory=4096;
  let count=0;
  try{
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/labs/blueprints')return {ok:true,json:async()=>[small,big]};
      if(url==='/api/simple/labs/packs'&&opts?.method==='POST'){
        ++count;
        const request=JSON.parse(opts.body);
        assert.deepEqual(request,{...small.design,name:'My lab'});
        return {ok:true,json:async()=>({id:'new',name:request.name})};
      }
      return original(url,opts);
    };
    await click('nav [data-view=labs]');
    await click('[data-lab-list=blueprints]');
    assert.equal(w.location.hash,'#labs/blueprints');
    assert.equal(doc.querySelectorAll('.blueprint-card').length,2);
    const search=$('.blueprint-filters input'),memory=$('[aria-label="Total memory"]');
    search.value='nginx';search.dispatchEvent(new w.Event('input'));
    memory.value='2';memory.dispatchEvent(new w.Event('change'));
    assert.equal(doc.querySelectorAll('.blueprint-card').length,1);
    assert.match($('.blueprint-card').textContent,/1 GiB RAM/);
    await click('[data-blueprint=web]');
    assert.equal($('[name=lab_name]').value,'Web server');
    assert.equal($('[name=memory_gb]').value,'1');
    assert.equal(count,0);
    $('[name=lab_name]').value='My lab';
    await click('#lab-next');
    assert.equal(count,1);
    assert.equal($('#lab-title').textContent,'Lab saved');
    assert.equal(small.design.name,'Web server');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Windows Server trial keeps the ISO behind registration and separate download approval',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const id='windows-server-2025-eval',evaluation_page='https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-2025';
  const posts=[];
  try{
    w.fetch=async (url,opts)=>{
      const prefix='/api/simple/media';
      if(!url.startsWith(prefix))return original(url,opts);
      const ok=data=>({ok:true,json:async()=>data});
      if(url===prefix)return ok({node:'pve',nodes:[{node:'pve',status:'online'}],warnings:[],files:[],driver_isos:[],
        destinations:[{storage:'local',available_bytes:10*2**30}],downloads:[{id:'virtio',label:'Guest tools'},
          {id,label:'Windows Server 2025 Evaluation',origin:'Microsoft',evaluation_page}]});
      posts.push(JSON.parse(opts.body));
      if(url===prefix+'/plan')return ok({id:'trial',operation:'iso-download',node:'pve',filename:'Server-Eval.iso',
        volume:'local:iso/Server-Eval.iso',url:'https://software-static.download.prss.microsoft.com/image.iso',size:8152356864,evaluation_page});
      if(url===prefix+'/run')return ok({id:'download'});
      throw Error(url);
    };
    await click('nav [data-view=media]');
    await click('[data-get-eval]');
    assert.equal($('#manage-fields [name=source]').value,id);
    assert.equal($('#iso-terms a').href,evaluation_page);
    assert.match($('#iso-terms').textContent,/180 days.*10 days/);
    await click('#manage-submit');
    assert.equal(posts[0].source,id);
    assert.match($('#manage-fields').textContent,/Server-Eval.iso.*7.59 GiB/);
    await click('#manage-submit');
    assert.equal(posts.length,1);
    assert.match($('#manage-error').textContent,/registration/);
    await click('[name=evaluation_confirmed]');
    await click('#manage-submit');
    assert.deepEqual(posts[1],{plan_id:'trial',confirmed:true,risk_confirmed:false,evaluation_confirmed:true});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('ISO Library shows attachment blockers and cancels an unconfirmed upload',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  const click=async selector=>{doc.querySelector(selector).click();await f.settle()};
  try {
    const source='local:iso/system.iso';
    const listing={node:'pve',nodes:[{node:'pve',status:'online'}],warnings:[],files:[
      {id:source,name:'system.iso',location:'proxmox',storage:'local',family:'other',bytes:50000}],
      destinations:[{storage:'local',available_bytes:2**30}],driver_isos:[],downloads:[
        {id:'virtio',label:'VirtIO',origin:'fedorapeople.org',published_sha256:false}]};
    const fetch=w.fetch,posts=[];
    w.fetch=async(url,opts)=>{
      if(!url.startsWith('/api/simple/media'))return fetch(url,opts);
      const suffix=url.slice('/api/simple/media'.length);
      const response=data=>({ok:true,json:async()=>data});
      if(!suffix)return response(listing);
      posts.push(suffix);
      if(suffix==='/usage')return response({can_delete:false,reason:'This ISO is in use.',
        users:[{name:'dc<1>',vmid:201,node:'pve',slot:'ide2',state:'snapshot ready'}]});
      if(suffix==='/uploads')return response({upload_id:'temporary',chunk_size:30000});
      if(suffix==='/uploads/temporary/chunk'){
        assert.equal(opts.headers['Content-Type'],'application/octet-stream');
        return response({offset:Number(opts.headers['X-Upload-Offset'])+opts.body.size});
      }
      if(suffix==='/plan'){
        assert.deepEqual(JSON.parse(opts.body),{node:'pve',operation:'upload',storage:'local',upload_id:'temporary'});
        return response({id:'review',operation:'iso-upload',volume:'local:iso/test.iso',filename:'test.iso',node:'pve',sha256:'a'.repeat(64)});
      }
      if(suffix==='/uploads/temporary/cancel')return response({cancelled:true});
      throw Error(url);
    };
    await click('nav [data-view=media]');
    await click('[data-iso-details]');
    const fields=doc.querySelector('#manage-fields');
    assert.match(fields.textContent,/dc<1>.*201.*snapshot ready/);
    assert.equal(fields.querySelector('.iso-delete'),null);
    await click('#manage-close');
    await click('[data-add-iso]');
    await click('.iso-source button:nth-child(2)');
    assert.match(fields.textContent,/independent hash/);
    await click('.iso-source button:first-child');
    const input=fields.querySelector('input[type=file]');
    Object.defineProperty(input,'files',{value:[new w.File([new Uint8Array(50000)],'test.iso')]});
    doc.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{cancelable:true}));
    await f.settle();
    assert.match(fields.textContent,/test\.iso/);
    assert.equal(doc.querySelector('#manage-submit').textContent,'Save to storage');
    await click('#manage-close');
    assert.deepEqual(posts,['/usage','/uploads','/uploads/temporary/chunk','/uploads/temporary/chunk','/plan','/uploads/temporary/cancel']);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('machine sections follow history, lazily read measurements and review only the adapter selected',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const target={node:'pve',vmid:201}, machine={...target,name:'Test VM',identity:'original',status:'running',platform:'linux',
    addresses:[],jobs:[],connection:{},memory:4294967296,cores:2,logins:[],hardware:{tags:[],drives:[],networks:[
      {slot:'net0',bridge:'vmbr0',mac:'00:11:22:33:44:55',connected:true,model:'virtio'}],revision:'revision1',boot_order:[],optical_slots:[]}};
  const requests=[];
  const $=s=>doc.querySelector(s),click=async selector=>{$(selector).click();await f.settle()};
  w.fetch=async(url,opts={})=>{
    const ok=value=>({ok:true,json:async()=>value});
    if(url==='/api/simple/machine')return ok(machine);
    if(url==='/api/simple/machine/backup')return ok({latest:null,coverage:{status:'partial',stores:[{storage:'usb',status:'offline'}]}});
    if(url==='/api/manage/snapshots/pve/201')return ok([{name:'clean',snaptime:300,checkpoint:{name:'<Lab>',run_id:'course'}}]);
    if(url==='/api/simple/labs/runs/course')return ok({name:'training',server_id:f.server.id,id:'course',status:'succeeded',
      machines:[{mode:'create',owned:true}]});
    if(url==='/api/simple/labs/runs/course/maintenance')return ok({server_id:f.server.id,run_id:'course',checkpoints:[],timers:[]});
    if(url==='/api/simple/machine/metrics'){
      requests.push(JSON.parse(opts.body));return ok({samples:[{time:1,cpu:0},{time:2,cpu:null},{time:3,cpu:.45}]});
    }
    if(url==='/api/simple/machine/options')return ok({network:[{iface:'vmbr1',type:'bridge'}]});
    if(url==='/api/manage/plan'){
      requests.push(JSON.parse(opts.body));
      return ok({id:'plan',operation:'network',targets:[machine],dangerous:true,notes:['Check <link>'],
        changes:[{label:'Bridge',before:'vmbr0',after:'vmbr1'}]});
    }
    return original(url,opts);
  };
  try{
    await click('.machine-link');
    assert.ok($('.machine-controls a[href^="/static/console.html"]'));
    await click('[data-vm-section=backups]');
    assert.match($('#vm-section').textContent,/Backup unknown · usb \(offline\)/);
    await click('[data-vm-section=snapshots]');
    assert.match($('#vm-timeline').textContent,/Lab checkpoint · <Lab>/);
    assert.equal($('#vm-timeline lab'),null);
    await click('[data-vm-action=checkpoint-lab]');
    assert.ok($('[data-new-point]'));
    $('#lab-dialog').close();
    assert.equal(requests.length,0);
    await click('[data-vm-section=performance]');
    assert.match(w.location.hash,/201\/performance$/);
    assert.equal($('.performance-stats strong').textContent,'45%');
    assert.equal(doc.querySelectorAll('.trace').length,2);
    $('#sample-time').value='0';$('#sample-time').dispatchEvent(new w.Event('input'));
    assert.equal($('.performance-stats strong').textContent,'0%');
    assert.deepEqual(requests[0],{...target,identity:'original',timeframe:'hour'});
    await click('[data-vm-section=network]');await click('[data-vm-action=network]');
    const form=$('#manage-form');
    form.elements.bridge.value='vmbr1';form.elements.vlan.value='23';form.elements.connected.checked=false;
    await click('#manage-submit');
    assert.deepEqual(requests[1],{operation:'network',targets:[target],identity:'original',revision:'revision1',
      settings:{slot:'net0',bridge:'vmbr1',vlan:23,connected:false}});
    assert.match($('.vm-changes').textContent,/vmbr0.*vmbr1/);
    assert.equal($('#manage-fields link'),null);
    await click('#manage-submit');assert.match($('#manage-error').textContent,/Confirm/);
    await click('#manage-back');assert.equal(form.elements.vlan.value,'23');
    await click('#manage-close');
    w.location.hash='#machine/selected-server/pve/201/overview';await f.settle();
    assert.equal($('#vm-overview').hidden,false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('watch installation is offered before the new VM appears and cannot cross servers',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const log=doc.createElement('pre');doc.body.append(log);
    const job={id:'install',action:'simple',target:{node:'pve',vmid:202,name:'fresh'},server_id:'selected-server',status:'queued'};
    w.jobWindowsActions(job,log);
    const link=doc.querySelector('.job-downloads a');
    assert.equal(link.pathname,'/static/console.html');
    assert.equal(link.hash,'#server=selected-server&job_id=install&watch=1');
    w.jobWindowsActions({...job,server_id:'different'},log);
    assert.equal(doc.querySelector('.job-downloads a'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('machine inventory is the landing screen with advanced tools collapsed',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    assert.match(w.document.querySelector('h1').textContent,/^Inventory$/);
    w.document.querySelector('nav [data-view=create]').click();await f.settle();
    assert.equal(w.document.querySelector('h1').textContent,'Create machine');
    assert.ok(w.document.querySelector('[data-simple="windows"]'));
    assert.ok(w.document.querySelector('[data-simple="ubuntu"]'));
    assert.equal(w.document.querySelector('.advanced-nav').open,false);
    assert.ok(f.calls.some(([url])=>url==='/api/simple/resources'));
    assert.equal(f.calls.some(([url])=>url==='/api/state'),false);
    assert.ok(f.calls.some(([url])=>url==='/api/activity'));
    w.document.querySelector('[data-view="backups"]').click();await f.settle();
    assert.equal(f.calls.filter(([url])=>url==='/api/state').length,1);
    assert.equal(w.document.querySelector('h1').textContent,'Backups');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('advanced activity views filter jobs and preserve the full Progress history',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const rows=['backup','ansible','start'].map(action=>({id:action,action,status:'succeeded',created:1}));
    Object.defineProperty(w.document,'hidden',{value:false});
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>url==='/api/activity'?activityResponse(rows):fetch(url,opts);
    await w.eval('pollDashboard()');
    for(const [view,expected] of [['backups',['backup']],['ansible',['ansible']],['jobs',['backup','ansible','start']]]){
      w.document.querySelector('nav [data-view="'+view+'"]').click();
      await f.settle();
      assert.deepEqual([...w.document.querySelectorAll('#content [data-log]')].map(button=>button.dataset.log),expected);
    }
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('job logs load on open and update only when the open job changes',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    Object.defineProperty(w.document,'hidden',{value:false});
    const job={id:'test-job',action:'backup',target:{vmid:201},updated:1,created:1,status:'running'};
    let reads=0;
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      if(url==='/api/activity')return activityResponse([{...job}]);
      if(url==='/api/jobs/test-job'){reads++;return {ok:true,json:async()=>({...job,log:'progress '+job.updated})}}
      return fetch(url,opts);
    };
    await w.eval('pollDashboard()');
    assert.equal(reads,0);
    w.document.querySelector('[data-log]').click();await f.settle();
    assert.equal(w.document.querySelector('#job-log').textContent,'progress 1');
    await w.eval('pollDashboard()');
    assert.equal(reads,1);
    job.updated++;job.status='succeeded';
    await w.eval('pollDashboard()');
    assert.equal(w.document.querySelector('#job-log').textContent,'progress 2');
    assert.equal(reads,2);
    assert.equal(f.calls.some(([url])=>url==='/api/state'),false);
  }finally{f.close()}
});

test('Activity shows older active and blocked jobs, searches public targets and pages without losing focus',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const row={id:'new',action:'manage',operation:'tasks',display_name:'Run scripts',status:'succeeded',created:100,updated:120,
      targets:[{node:'north',vmid:202,name:'<files>'},{node:'south',vmid:203,name:'backup'}]};
    const waiting={id:'waiting',action:'simple',status:'waiting',wait_deadline:3650,created:2,target:{vmid:201,name:'old-web'}};
    const blocked={id:'blocked',action:'simple',status:'blocked',created:1,target:{vmid:205,name:'dependent'}};
    const counts={all:102,active:1,attention:1};
    let completeSearch,unchanged=false;
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      if(url==='/api/activity'){
        if(unchanged){
          assert.equal(opts.headers['If-None-Match'],'"one"');
          return {status:304,ok:false,json:()=>assert.fail('304 has no body')};
        }
        return {...activityResponse([row],{counts,next_before:'new',older_active:[waiting]}),headers:{get:()=>'"one"'}};
      }
      if(url==='/api/activity?before=new')return activityResponse([waiting,blocked],{counts});
      if(url==='/api/activity?filter=attention')return activityResponse([blocked],{counts});
      if(url==='/api/activity?q=old-web')return activityResponse([waiting],{counts});
      if(url==='/api/activity?q=stale')return new Promise(resolve=>{completeSearch=resolve});
      return fetch(url,opts);
    };
    await w.eval('refresh()');
    const click=selector=>doc.querySelector(selector).click();
    const ids=()=>[...doc.querySelectorAll('#content [data-log]')].map(b=>b.dataset.log);
    click('nav [data-view=jobs]');await f.settle();
    assert.deepEqual(ids(),['new']);
    assert.match(doc.querySelector('.job-action').textContent,/Run scripts/);
    assert.match(doc.querySelector('#content').textContent,/<files>/);
    assert.equal(doc.querySelector('#content files'),null);
    assert.match(doc.querySelector('[data-activity-filter=active]').textContent,/1/);
    assert.match(doc.querySelector('[data-activity-filter=all]').textContent,/102/);
    click('[data-page=older]');await f.settle();assert.deepEqual(ids(),['waiting','blocked']);
    assert.match(doc.querySelector('#activity-results').textContent,/Guest setup deadline/);
    assert.match(doc.querySelector('#activity-results').textContent,/Prerequisite unsuccessful/);
    click('[data-page=newer]');await f.settle();assert.deepEqual(ids(),['new']);
    click('[data-activity-filter=active]');await f.settle();assert.deepEqual(ids(),['waiting']);
    click('[data-activity-filter=attention]');await f.settle();assert.deepEqual(ids(),['blocked']);
    click('[data-activity-filter=all]');
    const field=doc.querySelector('#activity-search');
    const search=q=>{field.value=q;field.form.requestSubmit()};
    search('stale');await f.settle();search('old-web');await f.settle();
    completeSearch(activityResponse([row],{counts}));await f.settle();
    assert.deepEqual(ids(),['waiting']);
    field.focus();unchanged=true;
    Object.defineProperty(doc,'hidden',{value:false});
    await w.eval('pollDashboard()');
    assert.equal(doc.activeElement,field);assert.equal(field.value,'old-web');
    click('#activity-clear');await f.settle();assert.deepEqual(ids(),['new']);
    doc.querySelector('.job-target details').open=true;
    doc.querySelector('[data-log=new]').focus();
    unchanged=false;
    w.fetch=async url=>url==='/api/activity'?activityResponse([{...row,status:'queued',prerequisites_remaining:1},
      {id:'legacy',action:'start',summary_unavailable:true,created:2,status:'failed'}]):fetch(url);
    await w.eval('pollDashboard()');
    assert.equal(doc.activeElement.dataset.log,'new');
    assert.equal(doc.querySelector('.job-target details').open,true);
    assert.match(doc.querySelector('.job-state').textContent,/1 prerequisite left/);
    assert.match(doc.querySelector('#activity-results').textContent,/Job details unavailable/);
    assert.equal(doc.querySelector('[data-log=legacy]'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Activity and job logs work during inventory outages and recover from a failed history read',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const fetch=w.fetch;
    let offline=true;
    const job={id:'done',action:'start',status:'succeeded',target:{vmid:307,node:'lab'},created:1,updated:2};
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/resources')throw Error('Host unreachable');
      if(url==='/api/activity'){
        if(offline)throw Error('Dashboard unavailable');
        return activityResponse([job]);
      }
      if(url==='/api/jobs/done')return {ok:true,json:async()=>({...job,log:'Guest started'})};
      return fetch(url,opts);
    };
    doc.querySelector('nav [data-view=jobs]').click();
    await w.eval('refresh()');
    assert.match(doc.querySelector('#content').textContent,/could not|unavailable/i);
    assert.doesNotMatch(doc.querySelector('#content').textContent,/No jobs/);
    offline=false;doc.querySelector('#activity-retry').click();await f.settle();
    doc.querySelector('[data-log=done]').click();await f.settle();
    assert.match(doc.querySelector('#job-log').textContent,/Guest started/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('inventory keeps filters and runs software on exactly the checked machines',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    f.records.connections.push({node:'pve',vmid:201,platform:'linux'});
    w.document.querySelector('[data-machine-key]').click();
    const search=w.document.querySelector('#machine-search');
    search.value='201';search.dispatchEvent(new w.Event('input'));
    w.document.querySelector('[data-machine-status="stopped"]').click();
    assert.match(w.document.querySelector('#machine-rows').textContent,/No machines match/);
    w.document.querySelector('[data-machine-status="all"]').click();
    assert.equal(w.document.querySelector('[data-machine-key]').checked,true);
    w.document.querySelector('#run-selected').click();await f.settle();
    const form=w.document.querySelector('#manage-form');
    assert.equal(form.querySelector('select[name=os]'),null);assert.equal(form.elements.packages,undefined);
    assert.equal(form.elements.guest_password,undefined);
    form.elements.script.value='linux-package';form.elements.script.dispatchEvent(new w.Event('change'));
    form.querySelector('[data-add-script]').click();
    form.querySelector('[data-run-param=package]').value='curl';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const plan=f.calls.find(([url])=>url==='/api/simple/existing-plan')[1];
    assert.deepEqual(plan.targets,[{node:'pve',vmid:201}]);
    assert.deepEqual(plan.tasks,[{id:'linux-package',params:{package:'curl'}}]);
    assert.equal(f.calls.some(([url,data])=>url==='/api/simple/software'&&data),false);
  }finally{f.close()}
});

test('unknown OS asks for a choice and build prerequisites lead to server settings',async()=>{
  const f=await fixture({ssh_fingerprint:''},true),{w}=f;
  try{
    const fetch=w.fetch;
    w.fetch=(url,opts)=>url==='/api/simple/software'?
      Promise.resolve({ok:true,json:async()=>({platforms:{'pve:201':null},features:[]})}):fetch(url,opts);
    w.document.querySelector('[data-simple=apply][data-id]').click();await f.settle();
    const form=w.document.querySelector('#manage-form');
    assert.equal(form.elements.os.value,'');
    assert.equal(form.elements.packages,undefined);
    form.elements.os.value='linux';form.elements.os.dispatchEvent(new w.Event('change'));
    assert.equal(form.elements.guest_username.value,'ubuntu');
    w.document.querySelector('#manage-close').click();
    await f.build('ubuntu');
    assert.equal(w.document.querySelector('.server-advanced').open,true);
    assert.equal(w.document.activeElement.name,'ssh_fingerprint');
    assert.equal(f.calls.some(([url])=>url==='/api/simple/options'),false);
  }finally{f.close()}
});

test('library shortcut preselects a script, offers its defaults, and sends only named overrides',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    f.records.tasks.push({id:'service-test',name:'Start service',platform:'windows',kind:'ansible',
      parameters:{service:'Service name'},defaults:{service:'Spooler'},body:'- name: Start service'});
    f.records.connections.push({node:'pve',vmid:201,platform:'windows'});
    doc.querySelector('[data-view=scripts]').click();await f.settle();
    doc.querySelector('[data-simple-task="service-test"]').click();await f.settle();
    const form=doc.querySelector('#manage-form');
    form.elements.target.click();form.requestSubmit();await f.settle();
    assert.equal(form.elements.script.value,'service-test');
    assert.equal(form.elements.credential_id,undefined);assert.equal(form.elements.packages,undefined);
    const input=form.querySelector('[data-run-param=service]');
    assert.equal(input.value,'Spooler');input.value='Bad name';
    assert.equal(input.validity.patternMismatch,true);
    form.requestSubmit();await f.settle();
    assert.equal(f.calls.some(([url])=>url==='/api/simple/existing-plan'),false);
    input.value='W32Time';
    form.requestSubmit();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/simple/existing-plan')[1],
      {targets:[{node:'pve',vmid:201}],tasks:[{id:'service-test',params:{service:'W32Time'}}]});
    doc.querySelector('[data-edit-run]').click();await f.settle();
    assert.equal(form.querySelector('[data-run-param]').value,'W32Time');
  }finally{f.close()}
});

test('the built-in domain controller script prompts for a masked restore password',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const id='windows-domain-controller';
    f.records.tasks.push({id,builtin:true,kind:'ansible',platform:'windows',name:'Set up a Windows domain controller',
      description:'First controller of a new forest.',body:'- name: Promote the server',
      parameters:{domain_name:'DNS name',dsrm_password:'Restore password'},
      input_types:{domain_name:{type:'dns_domain'},dsrm_password:{type:'password'}}});
    f.records.connections.push({node:'pve',vmid:201,platform:'windows'});
    doc.querySelector('[data-view=scripts]').click();await f.settle();
    const button=doc.querySelector('[data-simple-task="'+id+'"]');
    assert.equal(button.closest('article').querySelector('[data-mg="edit-tasks"]'),null);
    button.click();await f.settle();
    const form=doc.querySelector('#manage-form');
    form.elements.target.click();form.requestSubmit();await f.settle();
    const password=form.querySelector('[data-run-param=dsrm_password]');
    assert.equal(password.type,'password');assert.equal(password.autocomplete,'new-password');
    password.value='Literal !{{chars}} #123';
    form.querySelector('[data-run-param=domain_name]').value='ad.example.test';
    form.requestSubmit();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/simple/existing-plan')[1].tasks,
      [{id,params:{domain_name:'ad.example.test',dsrm_password:'Literal !{{chars}} #123'}}]);
  }finally{f.close()}
});

test('script catalog filters builtins and saved source and opens a lab using the selected script',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    f.records.tasks.push({id:'folder',name:'Project directory',kind:'ansible',platform:'linux',
      parameters:{owner:'Folder owner'},defaults:{owner:'operator'},body:'- ansible.builtin.file: {path: /opt/team, state: directory}'});
    doc.querySelector('nav [data-view=scripts]').click();await f.settle();
    const search=doc.querySelector('[data-library-filter=query]'),platform=doc.querySelector('[data-library-filter=platform]');
    assert.ok(doc.querySelector('[data-library-id=install-chocolatey]'));
    search.value='owner';search.dispatchEvent(new w.Event('input',{bubbles:true}));
    const shown=()=>[...doc.querySelectorAll('[data-library-id]:not([hidden])')];
    assert.deepEqual(shown().map(e=>e.dataset.libraryId),['folder']);
    assert.match(shown()[0].textContent,/Default operator/);
    assert.match(shown()[0].querySelector('pre').textContent,/\/opt\/team/);
    platform.value='windows';platform.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(shown().length,0);assert.equal(doc.querySelector('[data-library-empty]').hidden,false);
    let launch;w.openLabDesigner=(...args)=>{launch=args};
    platform.value='linux';platform.dispatchEvent(new w.Event('change',{bubbles:true}));
    shown()[0].querySelector('[data-script-to-lab]').click();assert.deepEqual(launch,[null,'folder']);
    const reset=doc.querySelector('[data-library-reset]');
    reset.click();
    assert.ok(reset.hidden);assert.equal(search.value,'');assert.equal(platform.value,'');
    assert.equal(doc.activeElement,search);
    assert.equal(shown().length,f.records.tasks.length);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('standalone runs select exact targets and review every library script in order before queueing',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    f.records.tasks.push({id:'report',name:'Collect details',kind:'powershell',platform:'windows',body:'Write-Output draft'});
    f.records.connections.push({node:'pve',vmid:201,platform:'windows'});
    const original=w.fetch;let plan;
    w.fetch=async(url,options)=>{
      if(url==='/api/simple/existing-plan'){
        plan=JSON.parse(options.body);
        return {ok:true,json:async()=>({id:'run-plan',operation:'tasks',targets:[{node:'pve',vmid:201,name:'Test VM'}],
          tasks:[{name:'Collect details',params:{},source:'Write-Output reviewed'},{name:'Install Chocolatey',params:{}}],dangerous:true})};
      }
      return original(url,options);
    };
    doc.querySelector('nav [data-view=run-scripts]').click();await f.settle();
    assert.equal(doc.querySelector('h1').textContent,'Run scripts');
    const next=doc.querySelector('[data-choose-run-scripts]');
    assert.ok(next.disabled);doc.querySelector('[data-run-target]').click();assert.ok(!next.disabled);
    next.click();await f.settle();
    const form=doc.querySelector('#manage-form'),choose=form.elements.script;
    for(const id of ['install-chocolatey','report']){
      choose.value=id;choose.dispatchEvent(new w.Event('change'));form.querySelector('[data-add-script]').click();
    }
    form.querySelector('[data-task-action=up][data-index="1"]').click();
    assert.equal(doc.activeElement.dataset.index,'0');
    form.requestSubmit();await f.settle();
    assert.deepEqual(plan,{targets:[{node:'pve',vmid:201}],tasks:[{id:'report',params:{}},{id:'install-chocolatey',params:{}}]});
    assert.equal(form.querySelectorAll('.reviewed-scripts li').length,2);assert.match(form.textContent,/Write-Output reviewed/);
    assert.doesNotMatch(form.textContent,/Write-Output draft/);
    assert.ok(form.querySelector('[name=risk_confirmed]'));assert.ok(!f.calls.some(([url])=>url==='/api/manage/run'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('one-off script review retains source and parameters and never saves a library entry',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    f.records.connections.push({node:'pve',vmid:201,platform:'linux'});
    doc.querySelector('[data-simple=apply][data-id]').click();await f.settle();
    const form=doc.querySelector('#manage-form');
    doc.querySelector('[data-run-mode=once]').click();
    const source='- ansible.builtin.service:\n    name: "{{ proxmate_inputs.service }}"\n    state: started';
    form.elements.body.value=source;form.elements.body.dispatchEvent(new w.Event('input'));
    form.querySelector('[data-run-param=service]').value='cron';
    form.requestSubmit();await f.settle();
    const payload=f.calls.find(([url])=>url==='/api/simple/existing-plan')[1];
    assert.deepEqual(payload.one_off,{kind:'ansible',platform:'linux',body:source,parameters:{service:'service'},params:{service:'cron'}});
    assert.equal(payload.credential_id,undefined);
    assert.equal(f.calls.some(([url,body])=>url==='/api/manage/tasks'&&body),false);
    doc.querySelector('[data-edit-run]').click();await f.settle();
    assert.equal(form.elements.body.value,source);assert.equal(form.querySelector('[data-run-param]').value,'cron');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Operations reviews power for the checked machines without asking for a guest login',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      const reply=await fetch(url,opts);
      if(url==='/api/manage/plan')return {ok:true,json:async()=>({id:'power-plan',operation:'shutdown',tasks:[],targets:[{node:'pve',vmid:201,name:'Test VM'}]})};
      return reply;
    };
    doc.querySelector('[data-machine-key]').click();
    doc.querySelector('[data-bulk-power=shutdown]').click();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/manage/plan')[1],{operation:'shutdown',targets:[{node:'pve',vmid:201}]});
    assert.equal(f.calls.some(([url])=>url==='/api/manage/run'),false);
    assert.equal(doc.querySelector('#manage-form').elements.credential_id,undefined);
    doc.querySelector('#manage-form').requestSubmit();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/manage/run')[1],{plan_id:'power-plan',confirmed:true,risk_confirmed:false});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Create loads detailed storage only when opening a Linux template clone',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const template={type:'qemu',template:1,node:'pve',vmid:9001,name:'linux-base',status:'stopped',maxcpu:2,maxmem:2147483648};
    w.eval('state.resources.push('+JSON.stringify(template)+')');
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      const reply=await fetch(url,opts);
      if(url==='/api/simple/software')return {ok:true,json:async()=>({platforms:{'pve:9001':'linux'}})};
      if(url==='/api/state'){const inventory=await reply.json();return {ok:true,json:async()=>({...inventory,resources:[...inventory.resources,template]})}}
      return reply;
    };
    doc.querySelector('nav [data-view=create]').click();
    assert.equal(f.calls.some(([url])=>url==='/api/state'),false);
    doc.querySelector('[data-clone-template="9001"]').click();await f.settle();
    assert.equal(doc.querySelector('#editor').open,true);
    assert.equal(doc.querySelector('#action-form [name=source]').value,'9001');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('inventory polling discovers external changes while preserving search input',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    Object.defineProperty(w.document,'hidden',{value:false});
    const fetch=w.fetch;
    w.fetch=(url,opts)=>url==='/api/simple/resources'?Promise.resolve({ok:true,json:async()=>[
      {type:'qemu',vmid:205,node:'pve',name:'external-vm',status:'running'}
    ]}):fetch(url,opts);
    const search=w.document.querySelector('#machine-search');
    search.focus();search.value='external';search.dispatchEvent(new w.Event('input'));
    await w.eval('lastInventoryRead=0;pollDashboard()');
    assert.equal(w.document.activeElement,search);
    assert.match(w.document.querySelector('#machine-rows').textContent,/external-vm/);
    assert.equal(w.document.querySelector('[data-machine-key]').dataset.machineKey,'pve:205');
  }finally{f.close()}
});

test('Inventory action menus make room, close on outside clicks and return focus on Escape',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const power=doc.querySelector('.operation-controls .machine-menu');
    const row=doc.querySelector('#machine-rows .machine-menu');
    const trigger=row.querySelector('summary');
    row.querySelector('div').style.position='absolute';
    trigger.getBoundingClientRect=()=>({top:680,bottom:720});
    row.querySelector('div').getBoundingClientRect=()=>({height:200});
    power.querySelector('summary').click();
    trigger.click();await f.settle();
    assert.equal(power.open,false);
    assert.equal(row.open,true);
    assert.equal(row.classList.contains('opens-up'),true);
    row.querySelector('button').focus();
    doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(row.open,false);
    assert.equal(doc.activeElement,trigger);
    trigger.getBoundingClientRect=()=>({top:120,bottom:160});
    trigger.click();await f.settle();
    assert.equal(row.classList.contains('opens-up'),false);
    doc.querySelector('h1').click();
    assert.equal(row.open,false);
    row.querySelector('div').style.position='static';
    let inlineScroll;
    row.scrollIntoView=options=>{inlineScroll=options.block};
    trigger.focus();trigger.click();await f.settle();
    assert.equal(inlineScroll,'nearest');
    assert.equal(row.classList.contains('opens-up'),false);
  }finally{f.close()}
});

test('Inventory shows host capacity, searchable tags, usage sorting and read-only containers',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,$=s=>doc.querySelector(s);
  try{
    const source=w.fetch,GiB=1024**3;
    const rows=[
      {node:'west',type:'node',status:'online',maxcpu:8,cpu:.46,maxmem:32*GiB,mem:17*GiB,uptime:86401},
      {node:'east',type:'node',status:'offline',maxcpu:8,cpu:.98},
      {node:'west',type:'storage',content:'images,rootdir',storage:'host-vm',status:'available',disk:80*GiB,maxdisk:100*GiB},
      {node:'west',type:'storage',content:'iso,backup',storage:'usb',status:'available',disk:99*GiB,maxdisk:100*GiB},
      {type:'lxc',node:'west',vmid:180,name:'<dns>',status:'running',mem:512*1024**2,uptime:7400},
      {type:'qemu',node:'west',vmid:201,name:'box2',tags:'test;network',status:'running',maxcpu:2,cpu:.04,mem:4*GiB,maxmem:8*GiB,uptime:8640},
      {type:'qemu',node:'west',vmid:202,name:'box10',tags:'files;office',status:'running',maxcpu:2,cpu:.96,mem:2*GiB,uptime:90000},
      {type:'qemu',node:'west',vmid:203,name:'box11',status:'stopped',maxcpu:4,mem:50*GiB}];
    w.fetch=(url,opts)=>url==='/api/simple/resources'?Promise.resolve({ok:true,json:async()=>rows}):source(url,opts);
    await w.eval('refresh()');
    const summary=$('#inventory-capacity summary');
    assert.match(summary.textContent,/46%/);assert.match(summary.textContent,/15 GiB free/);
    assert.match(summary.textContent,/80%/);assert.match(summary.textContent,/20 GiB free/);
    assert.match($('.inventory-offline').textContent,/1 node/);
    assert.match($('.capacity-details').textContent,/usb/);
    const sort=$('#machine-sort'),search=$('#machine-search');
    const first=()=>doc.querySelector('[data-machine-key]')?.dataset.machineKey;
    assert.equal(first(),'west:201');
    assert.equal($('#machine-rows .metric-cpu').value,4);
    assert.equal($('#machine-rows .metric-mem').value,50);
    assert.equal(doc.querySelectorAll('#machine-rows .metric-mem').length,1);
    assert.equal($('#run-selected').classList.contains('primary'),false);
    for(const [key,expected] of [['cpu','202'],['mem','201'],['uptime','202'],['vmid','201']]){
      sort.value=key;sort.dispatchEvent(new w.Event('change'));assert.equal(first(),'west:'+expected);
    }
    search.value='OFFICE';search.dispatchEvent(new w.Event('input'));
    $('#select-visible').click();assert.equal(first(),'west:202');
    assert.equal($('#run-selected').classList.contains('primary'),true);
    assert.equal(doc.querySelectorAll('[data-machine-key]:checked').length,1);
    search.value='';search.dispatchEvent(new w.Event('input'));
    assert.equal($('#select-visible').indeterminate,true);
    $('[data-machine-status=stopped]').click();
    assert.match($('#selection-info').textContent,/1 hidden/);
    $('#select-visible').click();assert.match($('#selection-info').textContent,/2 selected/);
    $('#clear-selection').click();assert.equal($('#inventory-selected').hidden,true);
    assert.equal($('#run-selected').classList.contains('primary'),false);
    assert.equal($('#machine-rows meter'),null);
    $('[data-machine-key]').click();$('#clear-selection').click();
    assert.equal($('[data-machine-key]').checked,false);
    $('[data-machine-key]').click();
    rows.find(g=>g.vmid===203).name='new-occupant';
    await w.eval('refresh()');
    assert.equal($('[data-machine-key]').checked,false);
    assert.match($('#notice').textContent,/Selection updated/);
    $('[data-machine-status=containers]').click();
    assert.match($('#machine-rows').textContent,/<dns>.*CT 180.*Read only/s);
    assert.equal($('#machine-rows dns, #machine-rows button, #machine-rows input'),null);
    assert.ok($('.operation-controls').hidden&&$('#inventory-selection').hidden);
    assert.equal(f.calls.some(([url])=>url.includes('backup-coverage')),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Inventory scans backups on request, filters by age and reviews the exact backup destination and VMs',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,$=s=>doc.querySelector(s);
  try{
    const source=w.fetch,submissions=[];
    const nodes=[{node:'pve',status:'partial',stores:[{storage:'vault',status:'checked'},{storage:'usb',status:'offline'}]}];
    const machines=[{vmid:201,node:'pve',name:'Test VM',status:'found',latest:{storage:'vault',ctime:1,size:2048}}];
    let failed=true,renamed=true;
    w.fetch=async(url,opts)=>{
      const reply=value=>({ok:true,json:async()=>value});
      if(url==='/api/simple/backup-coverage'){
        assert.deepEqual(JSON.parse(opts.body),{});assert.equal(opts.headers['X-Proxmate-Server'],f.server.id);
        if(failed)return {ok:false,status:502,json:async()=>({error:'Catalogue unavailable'})};
        return reply({server_id:f.server.id,checked_at:864000,nodes,machines});
      }
      if(url==='/api/manage/plan'){
        const d=JSON.parse(opts.body);submissions.push(d);
        return reply({id:'check',operation:'backup',settings:{backup_storage:d.backup_storage,
          backup_destinations:[{node:'pve',shared:true,available_bytes:72*1024**3}]},
          targets:[{node:'pve',vmid:201,name:renamed?'replacement':'Test VM'}]});
      }
      if(url==='/api/manage/run'){submissions.push(JSON.parse(opts.body));return reply({id:'done'})}
      if(url==='/api/jobs/done')return reply({id:'done',action:'manage',operation:'backup',log:'Queued.',status:'queued'});
      return source(url,opts);
    };
    const scan=async()=>{$('#check-backups').click();await f.settle()};
    await scan();assert.match($('#inventory-backups').textContent,/Catalogue unavailable/);
    failed=false;await scan();
    assert.match($('#inventory-backups').textContent,/usb \(offline\)/);
    assert.match($('#machine-rows').textContent,/Backup 9 days ago · vault/);
    const filter=$('#backup-filter');
    filter.value='missing';filter.dispatchEvent(new w.Event('change'));assert.equal($('[data-machine-key]'),null);
    filter.value='old';filter.dispatchEvent(new w.Event('change'));
    $('[data-machine-key]').click();$('#backup-selected').click();
    const form=$('#manage-form');
    assert.equal(form.elements.backup_storage.options.length,1);
    assert.equal(form.elements.backup_storage.value,'vault');
    const submit=async()=>{$('#manage-submit').click();await f.settle()};
    await submit();assert.match($('#manage-error').textContent,/machines or storage changed/);
    renamed=false;await submit();
    assert.deepEqual(submissions[1],{operation:'backup',targets:[{node:'pve',vmid:201}],backup_storage:'vault'});
    assert.match($('#manage-fields').textContent,/vault.*Test VM/s);
    assert.match($('#manage-fields').textContent,/Shared storage · 72 GiB free/);
    await submit();assert.equal(submissions.length,2);
    form.elements.confirmed.click();await submit();
    assert.deepEqual(submissions[2],{plan_id:'check',confirmed:true});
    assert.equal($('#job-log').dataset.job,'done');assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('a single VM timer defaults to shutdown and a destructive review requires the reviewed name',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      const r=await fetch(url,opts);
      if(url==='/api/simple/plan'){
        const plan=await r.json();
        plan.temporary=JSON.parse(opts.body).temporary;
        plan.machines[0].name='scratch';
      }
      return r;
    };
    await f.build('ubuntu');
    const form=doc.querySelector('#simple-form'), fields=form.elements;
    assert.equal(fields.lifetime.value,'');
    fields.name.value='scratch';
    fields.lifetime.value='4';fields.lifetime.onchange();
    assert.equal(fields.expiry.value,'shutdown');
    fields.expiry.value='delete';
    fields.count.value='2';fields.count.oninput();
    assert.equal(doc.querySelector('#lifetime').hidden,true);
    fields.count.value='1';fields.count.oninput();
    assert.equal(fields.lifetime.value,'');
    fields.lifetime.value='4';fields.lifetime.onchange();
    assert.equal(fields.expiry.value,'shutdown');
    fields.expiry.value='delete';fields.expiry.onchange();
    doc.querySelector('#simple-quick').click();await f.settle();
    const body=f.calls.find(([url])=>url==='/api/simple/plan')[1];
    assert.deepEqual(body.temporary,{hours:4,action:'delete'});
    assert.ok(!('lifetime' in body)&&!('expiry' in body));
    fields.temporary_confirmed.checked=true;
    fields.confirmed.checked=true;
    fields.delete_name.value='incorrect';
    doc.querySelector('#simple-next').click();await f.settle();
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/run'));
    fields.delete_name.value='scratch';
    doc.querySelector('#simple-next').click();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/simple/run')[1],{plan_id:'simple-plan',confirmed:true,
      risk_confirmed:false,temporary_confirmed:true,delete_name:'scratch'});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Home can extend a temporary VM from its last due time and cancel the timer',async()=>{
  const f=await fixture(),{w}=f,doc=w.document;
  try{
    const fetch=w.fetch,initial=Math.floor(Date.now()/1000)+3600;
    const timer={id:'timer',due:initial,enabled:true,label:'Shut down scratch',temporary:{action:'shutdown'}};
    const writes=[];
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/timers')return {ok:true,json:async()=>[structuredClone(timer)]};
      if(url.startsWith('/api/simple/timers/')){
        const body=JSON.parse(opts.body);
        writes.push([url,body]);
        if(url.endsWith('/extend'))timer.due+=body.hours*3600;
        else timer.enabled=false;
        return {ok:true,json:async()=>structuredClone(timer)};
      }
      return fetch(url,opts);
    };
    doc.querySelector('nav [data-view=home]').click();await f.settle();
    doc.querySelector('#home-timers [data-extend]').click();
    doc.querySelector('#manage-fields [name=hours]').value='8';
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.equal(Number(doc.querySelector('[data-due]').dataset.due),initial+8*3600);
    doc.querySelector('#home-timers [data-keep]').click();doc.querySelector('#manage-submit').click();
    await f.settle();
    assert.ok(doc.querySelector('#home-timers').hidden);
    assert.deepEqual(writes,[['/api/simple/timers/extend',{id:'timer',due:initial,hours:8,confirmed:true}],
                            ['/api/simple/timers/cancel',{id:'timer',confirmed:true}]]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('one simple wizard selects a named Windows edition, three machines and software',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    assert.equal(w.document.querySelector('#simple-dialog').open,true);
    assert.equal(form.elements.edition.value,'7');
    assert.match(form.elements.edition.textContent,/Desktop Experience/);
    assert.equal(form.elements.image_index,undefined);
    form.elements.count.value='3';form.elements.name.value='lab';form.elements.password.value='Password-Test#123';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    form.elements.chocolatey.click();form.elements.packages.value='7zip, git';form.querySelector('[name=feature]').checked=true;
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const plan=f.calls.find(c=>c[0]==='/api/simple/plan')[1];
    assert.equal(plan.count,'3');assert.equal(plan.edition,'7');
    assert.deepEqual(plan.tasks.map(t=>t.id),['install-chocolatey','chocolatey-package','chocolatey-package','windows-feature']);
    assert.match(w.document.querySelector('#simple-fields').textContent,/lab-03/);
    form.elements.confirmed.checked=true;
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const run=f.calls.find(c=>c[0]==='/api/simple/run');
    assert.deepEqual(run[1],{plan_id:'simple-plan',confirmed:true,risk_confirmed:false});
    assert.equal(run[2]['X-Proxmate-Server'],'selected-server');
    assert.equal(w.document.querySelector('#simple-fields').children.length,0);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('edition inspection preserves edits and ignores obsolete responses',async()=>{
  const f=await fixture({},true),{w}=f;
  const fetch=w.fetch,pending=[];
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/editions')return new Promise(resolve=>pending.push(resolve));
    const response=await fetch(url,opts);
    if(url==='/api/simple/options'){
      const options=await response.json();
      options.local_isos.push({id:'library:win_2022.iso',label:'win_2022.iso (ISO library)',windows_label:'Windows Server 2022'});
    }
    return response;
  };
  try{
    await f.build('windows');
    const form=w.document.querySelector('#simple-form'),next=w.document.querySelector('#simple-next');
    form.elements.source.value='library:win_2022.iso';
    form.elements.source.dispatchEvent(new w.Event('change'));await f.settle();
    assert.equal(pending.length,2);
    form.elements.name.value='custom';
    form.elements.password.value='Edited#12345';
    pending[1]({ok:true,json:async()=>({editions:[{index:2,label:'Custom edition'}]})});
    await f.settle();
    pending[0]({ok:false,json:async()=>({error:'Previous ISO is unreadable'})});
    await f.settle();
    assert.equal(form.elements.edition.value,'2');
    assert.equal(form.elements.name.value,'custom');
    assert.equal(form.elements.password.value,'Edited#12345');
    assert.equal(w.document.querySelector('#simple-error').textContent,'');
    assert.equal(next.disabled,false);
  }finally{f.close()}
});

test('browsing media and editing disks preserve the chosen edition and machine details',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  let lookups=0;
  w.fetch=async(url,opts)=>{
    const res=await fetch(url,opts);
    if(url==='/api/simple/editions'){
      lookups++;
      const result=await res.json();
      result.editions.push({index:8,name:'Standard Core',label:'Standard Core',desktop:false});
    }
    return res;
  };
  try{
    await f.build('windows');
    const form=doc.querySelector('#simple-form'),fields=form.elements;
    assert.equal(doc.activeElement.textContent,'1. Machine');
    fields.edition.value='8';fields.name.value='lab';fields.password.value='Example#12345';
    fields.count.value='3';fields.count.dispatchEvent(new w.Event('input'));
    assert.equal(doc.querySelector('#batch-names').textContent,'lab-01 … lab-03');
    doc.querySelector('#placement-details').open=true;doc.querySelector('#iso-details').open=true;
    fields.all_media.click();await f.settle();
    assert.equal(doc.activeElement,fields.all_media);
    assert.equal(doc.querySelector('#placement-details').open,true);assert.equal(doc.querySelector('#iso-details').open,true);
    assert.equal(fields.edition.value,'8');
    doc.querySelector('#disk-details').open=true;
    doc.querySelector('#add-data-disk').click();
    assert.equal(doc.activeElement,fields.disk_size_0);
    doc.querySelector('#simple-next').click();await f.settle();
    assert.equal(doc.activeElement.textContent,'2. Software & scripts');
    doc.querySelector('#simple-back').click();
    assert.equal(doc.activeElement.textContent,'1. Machine');
    assert.equal(fields.edition.value,'8');assert.equal(lookups,1);
    assert.equal(fields.name.value,'lab');assert.equal(fields.disk_label_0.value,'Data1');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('guided field help explains Ubuntu setup media and is safe to open with keyboard or tap',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options')(await response.json()).destinations[0].ubuntu_isos=[
      {id:'local:iso/ubuntu-24.04-live-server-amd64.iso',label:'Ubuntu Server ISO'}
    ];
    return response;
  };
  try{
    await f.build('ubuntu');
    const dialog=doc.querySelector('#simple-dialog');
    doc.querySelector('#installation-details').open=true;
    const storage=dialog.querySelector('[name=iso_storage]');
    const button=dialog.querySelector('[aria-label="Help for Setup media storage"]');
    const popup=dialog.querySelector('#guided-help-popup');
    assert.equal(storage.labels[0].textContent,'Setup media storage');
    assert.match(doc.getElementById(storage.getAttribute('aria-describedby')).textContent,/removes it after it verifies SSH/);
    button.dispatchEvent(new w.MouseEvent('pointerover',{bubbles:true}));
    assert.equal(popup.hidden,true);
    const hover=new w.MouseEvent('pointerover',{bubbles:true});
    Object.defineProperty(hover,'pointerType',{value:'mouse'});
    button.dispatchEvent(hover);
    assert.match(popup.textContent,/installer already on Proxmox stays where it is/);
    assert.equal(popup.hidden,false);
    button.focus();
    button.click();
    assert.equal(popup.hidden,false);
    button.click();
    assert.equal(popup.hidden,true);
    storage.focus();button.focus();
    assert.equal(popup.hidden,false);
    assert.equal(button.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})),false);
    assert.equal(popup.hidden,true);
    assert.equal(dialog.open,true);
    assert.equal(f.calls.some(([url])=>url==='/api/simple/plan'),false);
    const sourceKind=dialog.querySelector('[name=source_kind]');
    sourceKind.value='cloud';
    sourceKind.dispatchEvent(new w.Event('change',{bubbles:true}));
    const cloudHelp=dialog.querySelector('[aria-label="Help for Setup media storage"]');
    cloudHelp.click();
    assert.match(popup.textContent,/generated cloud-init ISO/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Ubuntu password sign-in is opt-in and clears when unchecked or switching to a template',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    await f.build('ubuntu');
    const form=doc.querySelector('#simple-form');
    assert.equal(form.elements.ubuntu_password_enabled.checked,false);
    assert.equal(form.elements.ubuntu_password,undefined);
    form.elements.ubuntu_password_enabled.click();
    assert.equal(form.elements.ubuntu_password.type,'password');
    assert.equal(form.elements.ubuntu_password.required,true);
    form.elements.ubuntu_password.value='Fixture password 123!';
    form.elements.ubuntu_password_enabled.click();
    form.elements.ubuntu_password_enabled.click();
    assert.equal(form.elements.ubuntu_password.value,'');
    form.elements.ubuntu_password.value='Fixture password 123!';
    form.elements.purpose.value='template';
    form.elements.purpose.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(form.elements.ubuntu_password_enabled,undefined);
    form.elements.purpose.value='vm';
    form.elements.purpose.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.equal(form.elements.ubuntu_password_enabled.checked,false);
    assert.equal(form.elements.ubuntu_password,undefined);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('machine settings group related controls and surface a missing WinRM network',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options')(await response.json()).destinations[0].management_cidr='';
    return response;
  };
  try{
    await f.build('windows');
    const form=doc.querySelector('#simple-form'),fields=form.elements;
    const groups=panel=>[...form.querySelectorAll(panel+' fieldset')].map(g=>
      [g.querySelector('legend').textContent,[...g.querySelectorAll('select,input')].map(el=>el.name)]);
    assert.deepEqual(groups('#placement-details'),[
      ['Destination',['node','storage','bridge']],['Hardware',['cores','memory_gb','disk']]
    ]);
    assert.deepEqual(groups('#installation-details'),[
      ['Setup media',['iso_storage','agent_iso']],['Windows guest',['management_cidr','locale','timezone']]
    ]);
    assert.equal(doc.querySelector('#placement-details').open,false);
    assert.equal(doc.querySelector('#installation-details').open,true);
    fields.memory_gb.value='8';fields.memory_gb.dispatchEvent(new w.Event('input'));
    assert.match(doc.querySelector('#placement-preview').textContent,/8 GiB RAM/);
    fields.management_cidr.value='192.0.2.0/24';fields.password.value='Example#12345';
    doc.querySelector('#simple-next').click();await f.settle();
    doc.querySelector('#simple-back').click();
    assert.equal(fields.management_cidr.value,'192.0.2.0/24');assert.equal(fields.memory_gb.value,'8');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('failed ISO inspection can be retried after a redraw without losing the form',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  let lookups=0;
  w.fetch=async(url,opts)=>{
    const res=await fetch(url,opts),result=await res.json();
    if(url==='/api/simple/options')result.destinations[0].isos[0].revision='v1';
    if(url==='/api/simple/editions'&&++lookups===1)result.editions=[];
    return res;
  };
  try{
    await f.build('windows');
    const form=doc.querySelector('#simple-form'),fields=form.elements,retry=doc.querySelector('#simple-retry-iso');
    fields.name.value='lab';fields.password.value='Example#12345';
    fields.all_media.click();await f.settle();
    assert.equal(lookups,1);assert.equal(retry.hidden,false);
    assert.match(doc.querySelector('#simple-error').textContent,/No Windows editions/);
    assert.equal(fields.edition.selectedOptions[0].text,'Editions unavailable');
    assert.equal(fields.edition.disabled,true);assert.equal(doc.querySelector('#simple-next').disabled,true);
    retry.click();await f.settle();
    assert.equal(lookups,2);assert.equal(retry.hidden,true);assert.equal(fields.edition.value,'7');
    assert.equal(fields.edition.disabled,false);assert.equal(doc.querySelector('#simple-next').disabled,false);
    assert.equal(fields.name.value,'lab');assert.equal(fields.password.value,'Example#12345');
    assert.equal(f.calls.some(([url])=>url==='/api/simple/plan'||url==='/api/simple/run'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

for(const [os,filename] of [['debian','debian-13.7.0-amd64-DVD-1.iso'],['rocky','Rocky-10.3-x86_64-dvd1.iso']])
  test(os+' Create discovers its own ISO, offers SSH and reviews Linux packages',async()=>{
  const f=await fixture({},true),{w}=f,fetch=w.fetch;
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options'){
      const data=await response.json();
      data.destinations[0][os+'_isos']=[{id:'ssd:iso/'+filename,label:filename}];
      data[os]={packages:[{id:'jq',name:'jq'}]};
    }
    return response;
  };
  try{
    await f.build(os);
    const form=w.document.querySelector('#simple-form');
    assert.equal(form.elements.username.value,os);
    assert.equal(form.elements.source.value,'ssd:iso/'+filename);
    assert.deepEqual(Array.from(form.elements.source_kind.options,o=>o.value),['iso']);
    const next=async()=>{form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle()};
    await next();
    form.querySelector('[name=common_program][value=jq]').click();
    await next();
    const plan=f.calls.find(c=>c[0]==='/api/simple/plan')[1];
    assert.equal(plan.os,os);
    assert.deepEqual(plan.tasks,[{id:'linux-package',params:{package:'jq'}}]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Ubuntu ISO review sends the selected Minimized image and derives its release from media',async()=>{
  const f=await fixture({},true),{w}=f,fetch=w.fetch;
  const source='ssd:iso/ubuntu-26.04.1-live-server-amd64.iso';
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options'){
      const options=await response.json();
      options.destinations[0].ubuntu_isos=[{id:source,label:'Ubuntu Server 26.04.1'}];
      options.ubuntu={release:'Ubuntu Server LTS',install_sources:{'ubuntu-server':'Standard','ubuntu-server-minimal':'Minimized'},
        packages:[],firewall:{default:'Ubuntu default'},updates:{default:'Ubuntu default'}};
    }
    return response;
  };
  try{
    await f.build('ubuntu');
    const form=w.document.querySelector('#simple-form');
    assert.equal(form.elements.ubuntu_install_source.value,'ubuntu-server');
    form.elements.ubuntu_install_source.value='ubuntu-server-minimal';
    for(let step=0;step<2;step++){
      form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    }
    const plan=f.calls.find(c=>c[0]==='/api/simple/plan')[1];
    assert.equal(plan.source,source);
    assert.equal(plan.ubuntu_install_source,'ubuntu-server-minimal');
    assert.equal(plan.profile,undefined);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Ubuntu simple setup has no ISO index, public-key or snippets-storage step',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    await f.build('ubuntu');
    const form=w.document.querySelector('#simple-form');
    assert.equal(form.elements.profile.value,'ubuntu-24.04');
    assert.equal(form.elements.ssh_key,undefined);assert.equal(form.elements.snippet_storage,undefined);
    assert.equal(form.elements.source,undefined);
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    form.elements.packages.value='curl';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.deepEqual(f.calls.find(c=>c[0]==='/api/simple/plan')[1].tasks,[{id:'linux-package',params:{package:'curl'}}]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Cluster overview keeps specialist controls attached to their VM',async()=>{
  const f=await fixture(),{w}=f,doc=w.document;
  try{
    const row=doc.querySelector('.inventory .machine-actions .row-actions');
    const id=row.querySelector('[data-simple=apply]').dataset.id;
    assert.ok(id);
    const menu=row.querySelector('details');
    menu.querySelector('summary').click();
    assert.equal(menu.open,true);
    const actions=[...menu.querySelectorAll('button')];
    assert.deepEqual(actions.map(b=>b.dataset.mg||b.dataset.action),
      ['manage-vm','connection','snapshots','backup','start','finish-setup','convert-template']);
    for(const action of actions)assert.equal(action.dataset.record||action.dataset.id,id);
    assert.ok(!doc.querySelector('.inventory [data-machine-key]'));
  }finally{f.close()}
});

test('all provisioning wizards open over LAN HTTP without crypto.randomUUID',async()=>{
  const f=await fixture(),{w}=f;
  try{
    Object.defineProperty(w.crypto,'randomUUID',{value:undefined,configurable:true});
    const keys=new Set();
    for(const kind of ['linux-cloud','windows','linux-iso']){
      await w.eval(`openWizard('${kind}')`);await f.settle();
      assert.equal(w.document.querySelector('#wizard').open,true,kind+' wizard opens');
      assert.equal(w.document.querySelector('#wizard-steps [aria-current=step]').textContent,'1. Source');
      const key=w.eval('wizard.key');
      assert.match(key,/^[a-f0-9]{32}$/);
      assert.equal(keys.has(key),false,'Each new draft gets a separate request key');
      keys.add(key);
      w.document.querySelector('#wizard-close').click();
    }
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('responses from the previous server cannot repopulate UI caches after replacement',async()=>{
  const f=await fixture(),{w}=f;
  try{
    let finish;
    w.fetch=()=>new Promise(resolve=>{finish=resolve});
    const pending=w.eval("api('manage/groups')");
    w.eval("serverInfo={...serverInfo,id:'replacement-server'}");
    finish({ok:true,status:200,json:async()=>[{id:'obsolete-group'}]});
    await assert.rejects(pending,/Server changed/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('dashboard backup is available before connecting and requires a fresh preview after a file change',async()=>{
  const f=await fixture({connected:false},true),{w}=f,doc=w.document;
  const original=w.fetch,calls=[];
  w.fetch=async(url,options)=>{
    if(!url.startsWith('/api/dashboard-backup/'))return original(url,options);
    calls.push([url,JSON.parse(options.body)]);
    return {ok:true,json:async()=>({mode:'portable',review:'sample',created:1700000000,destination:'Unconfigured dashboard',
      items:[{id:'0',kind:'script',name:'Report <host>',status:'new'},{id:'1',kind:'lab',name:'Existing',status:'connect a server'}],omitted:[]})};
  };
  try{
    doc.querySelector('nav [data-view="dashboard-backup"]').click();await f.settle();
    const download=doc.querySelector('#backup-download'),upload=doc.querySelector('#backup-upload');
    assert.equal(doc.querySelector('#workspace-location').textContent,'Backup & restore');
    download.elements.mode.value='portable';download.elements.mode.dispatchEvent(new w.Event('change'));
    assert.equal(download.elements.admin_password.disabled,true);
    Object.defineProperty(upload.elements.file,'files',{value:[new w.File(['test bytes'],'file.proxmate')]});
    upload.elements.passphrase.value='long enough passphrase';
    upload.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(calls[0][0],'/api/dashboard-backup/preview');
    assert.equal(calls[0][1].archive,Buffer.from('test bytes').toString('base64'));
    const choices=doc.querySelectorAll('#restore-review [name=selected]');
    assert.equal(choices[0].checked,true);assert.equal(choices[1].disabled,true);
    assert.equal(doc.querySelector('#restore-review host'),null);
    w.eval('render()');assert.equal(doc.querySelector('#backup-upload'),upload);
    upload.elements.passphrase.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(doc.querySelector('#restore-review').childElementCount,0);
    assert.equal(calls.length,1);assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('server settings test drafts without persisting or exposing saved passwords',async()=>{
  const f=await fixture(),{w}=f;
  try{
    w.document.querySelector('[data-view="server"]').click();await f.settle();
    const form=w.document.querySelector('#server-form');
    assert.equal(form.elements.password.value,'');
    assert.equal(form.elements.url.value,f.server.url);
    const summary=w.document.querySelector('.server-summary');
    assert.match(summary.textContent,/SSH fingerprintConfigured/);
    form.elements.password.value='new-draft-secret';
    form.elements.url.value='https://new-pve.example:8006';
    w.eval('render()');
    assert.equal(w.document.querySelector('#server-form'),form);
    assert.ok(summary.textContent.includes(f.server.url));
    assert.ok(!summary.textContent.includes('new-pve'));
    w.document.querySelector('#server-test').click();await f.settle();
    assert.match(w.document.querySelector('#server-result').textContent,/Connection successful/);
    const call=f.calls.find(c=>c[0]==='/api/server/test');
    assert.equal(call[1].expected_id,'selected-server');
    assert.equal(call[1].password,'new-draft-secret');
    assert.equal(call[1].verify_tls,true);
    assert.equal(f.calls.filter(c=>c[0]==='/api/server/connect').length,0);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('fresh installations show server setup without fetching inventory',async()=>{
  const f=await fixture({id:null,configured:false,connected:false,has_password:false,url:''});
  try{
    assert.ok(f.w.document.querySelector('#server-form'));
    assert.equal(f.calls.filter(c=>c[0]==='/api/state').length,0);
    assert.equal(f.w.document.querySelector('[name=password]').required,true);
    assert.equal(f.w.document.querySelector('#server-disconnect'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('disconnect clears old inventory and leaves scripts and credentials accessible',async()=>{
  const f=await fixture(),{w}=f;
  try{
    w.document.querySelector('[data-view="server"]').click();await f.settle();
    w.document.querySelector('#server-disconnect').click();await f.settle();
    assert.match(w.document.querySelector('#connection-label').textContent,/Disconnected/);
    assert.equal(w.document.querySelector('#server-disconnect'),null);
    w.document.querySelector('[data-view="machines"]').click();await f.settle();
    assert.ok(w.document.querySelector('#server-form'));
    assert.equal(w.document.querySelector('[data-action="start"]'),null);
    w.document.querySelector('[data-view="credentials"]').click();await f.settle();
    assert.match(w.document.querySelector('h1').textContent,/credentials/i);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('refresh after another tab replaces the server closes obsolete operation forms',async()=>{
  const f=await fixture(),{w}=f;
  try{
    w.document.querySelector('[data-action="start"]').click();await f.settle();
    assert.equal(w.document.querySelector('#editor').open,true);
    f.server.id='replacement-server';f.server.url='https://192.0.2.11:8006';
    w.document.querySelector('#editor').close();
    // Simulate an open draft while an explicit refresh discovers the replacement.
    w.document.querySelector('#editor').showModal();
    w.document.querySelector('#refresh').click();await f.settle();
    assert.equal(w.document.querySelector('#editor').open,false);
    const connection=w.document.querySelector('#connection-label');
    assert.equal(connection.textContent,new URL(f.server.url).host);
    assert.equal(connection.title,'Connected to '+f.server.url);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('machine page keeps the selected VM through discovery, login and return to inventory',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const machine={node:'pve',vmid:201,name:'Test VM',identity:'guest-a',platform:'linux',status:'running',
      addresses:[{host:'192.0.2.21',interface:'eth0'},{host:'192.0.2.22',interface:'eth1'}],
      jobs:[],logins:[{id:'linux-login',name:'Lab login',platform:'linux'}],connection:{}};
    const fetch=w.fetch;let checked;
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/machine')return {ok:true,json:async()=>structuredClone(machine)};
      if(url==='/api/simple/machine/backup')return {ok:true,json:async()=>({latest:null})};
      if(url==='/api/simple/machine/connect'){
        checked=JSON.parse(opts.body);
        machine.verified_at=100;machine.connection={updated:100,host:checked.host,platform:'linux',port:22,credential_id:checked.credential_id};
        return {ok:true,json:async()=>({verified_at:100})};
      }
      return fetch(url,opts);
    };
    w.document.querySelector('.machine-link').click();await f.settle();
    assert.match(w.location.hash,/machine\/selected-server\/pve\/201/);
    assert.equal(w.document.querySelector('h1').textContent,'Test VM');
    assert.equal(new URL(w.document.querySelector('.console-link').href).searchParams.get('vmid'),'201');
    w.document.querySelector('#machine-connect').click();
    const form=w.document.querySelector('#manage-form');
    assert.equal(form.elements.host.value,'');
    form.elements.host.value='192.0.2.22';form.elements.credential_id.value='linux-login';
    form.elements.credential_id.dispatchEvent(new w.Event('change'));
    assert.ok(form.elements.password.disabled);
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.deepEqual(checked,{node:'pve',vmid:201,identity:'guest-a',connection_revision:null,platform:'linux',host:'192.0.2.22',credential_id:'linux-login'});
    assert.equal(w.document.querySelector('#machine-connect').textContent,'Retest login');
    assert.ok(w.document.querySelector('#content [data-simple="apply"]'));
    assert.equal(form.elements.password,undefined);
    w.document.querySelector('.machine-back').click();
    assert.equal(w.document.querySelector('h1').textContent,'Inventory');
    assert.equal(w.location.hash,'#machines');assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('refresh network details selects the current IPv4 when the saved address has changed',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  let address='192.0.2.92';
  try{
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/machine')return {ok:true,json:async()=>({node:'pve',vmid:201,name:'Windows',identity:'vm',platform:'windows',status:'running',
        addresses:[{host:address},{host:'fd00::1'}],jobs:[],suggested_credential_id:'current',
        logins:[{id:'old',name:'Former VM',platform:'windows'},{id:'current',name:'Windows login',platform:'windows'}],
        connection:{host:'192.0.2.92',platform:'windows',port:5986,credential_id:'old'}})};
      if(url==='/api/simple/machine/backup')return {ok:true,json:async()=>({latest:null})};
      return original(url,opts);
    };
    doc.querySelector('.machine-link').click();await f.settle();
    address='192.0.2.60';doc.querySelector('#refresh-machine-network').click();await f.settle();
    assert.equal(doc.querySelector('#manage-dialog').open,true);
    assert.equal(doc.querySelector('#machine-connect').textContent,'Verify new address');
    const select=doc.querySelector('#manage-form').elements.host;
    assert.equal(select.value,address);assert.deepEqual([...select.options].map(o=>o.value),[address,'fd00::1']);
    assert.equal(doc.querySelector('#manage-form').elements.credential_id.value,'current');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

for(const source of ['inventory','failed job']){
  test('refresh connection from '+source+' discovers the VM and waits for Test and save',async()=>{
    const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
    const requests=[];
    const target={node:'pve',vmid:201};
    const data={...target,name:'Web server',identity:'vm',platform:'linux',status:'running',
      addresses:[{host:'192.0.2.60'},{host:'fd00::60'}],jobs:[],logins:[{id:'saved',name:'Lab login',platform:'linux'}],
      connection:{host:'192.0.2.17',platform:'linux',port:22,credential_id:'saved',updated:1}};
    try{
      w.fetch=async(url,opts)=>{
        if(url==='/api/jobs/failure')return {ok:true,json:async()=>({action:'manage',status:'failed',log:'job failed',
          connection_recovery:{server_id:f.server.id,targets:[{...target,reviewed_identity:'reviewed'}]}})};
        if(url.startsWith('/api/simple/machine')){
          requests.push([url,JSON.parse(opts.body)]);
          return {ok:true,json:async()=>url==='/api/simple/machine'?data:{}};
        }
        return original(url,opts);
      };
      if(source==='failed job'){
        w.eval("openJobLog('failure')");await f.settle();
        const button=doc.querySelector('.job-connection-actions button');
        assert.equal(button.textContent,'Refresh connection for pve:201');
        button.click();
      }else doc.querySelector('[data-refresh-connection="pve:201"]').click();
      await f.settle();
      assert.equal(doc.querySelector('#manage-dialog').open,true);
      assert.equal(doc.querySelector('#editor').open,false);
      assert.deepEqual(requests[0][1],source==='failed job'?{...target,reviewed_identity:'reviewed'}:target);
      const form=doc.querySelector('#manage-form');
      assert.equal(form.elements.host.value,'192.0.2.60');
      assert.equal(form.elements.credential_id.value,'saved');
      assert.match(doc.querySelector('#manage-fields').textContent,/192\.0\.2\.17/);
      assert.equal(requests.some(([url])=>url.endsWith('/connect')),false);
      form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
      assert.deepEqual(requests.find(([url])=>url.endsWith('/connect'))[1],
        {...target,identity:'vm',connection_revision:1,platform:'linux',host:'192.0.2.60',credential_id:'saved'});
      assert.equal(f.calls.some(([url])=>url==='/api/manage/run'),false);
      assert.deepEqual(f.errors,[]);
    }finally{f.close()}
  });
}

test('a late machine detail response cannot reopen a closed machine page',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const fetch=w.fetch;let resolve;
    w.fetch=(url,opts)=>url==='/api/simple/machine'?new Promise(done=>resolve=done):fetch(url,opts);
    w.document.querySelector('.machine-link').click();
    w.document.querySelector('.machine-back').click();
    resolve({ok:true,json:async()=>({name:'Obsolete guest'})});await f.settle();
    assert.equal(w.document.querySelector('h1').textContent,'Inventory');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Windows template review preserves the name, clone mode, disks and software inputs',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    w.eval("state.resources.push({type:'qemu',template:1,node:'pve',vmid:9000,name:'Server 2025 base'})");
    f.records.tasks.push({id:'share',name:'Configure share',platform:'windows',kind:'ansible',body:'test',parameters:{share_name:'Share name'},defaults:{share_name:'Lab'}});
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    form.elements.name.value='files-01';form.elements.source_kind.value='template';
    form.elements.source_kind.dispatchEvent(new w.Event('change'));await f.settle();
    assert.equal(form.elements.edition,undefined);
    assert.equal(form.elements.template_id.value,'9000');assert.equal(form.elements.clone_mode.value,'full');
    form.elements.generalized.checked=true;form.elements.password.value='Example-Secret#123';
    w.document.querySelector('#add-data-disk').click();
    form.elements.disk_size_0.value='80';form.elements.disk_label_0.value='Data';form.elements.disk_letter_0.value='F';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    form.elements.manual_updates.checked=true;
    form.querySelector('[data-section=scripts]').click();
    assert.equal(form.querySelector('[data-task-input]'),null);
    form.querySelector('[data-add-catalog=share]').click();
    let parameter=form.querySelector('[data-task-input=share_name]');
    assert.equal(parameter.value,'Lab');
    parameter.value='two words';assert.ok(!parameter.checkValidity());
    assert.ok(!parameter.closest('.software-pane').hidden);
    form.querySelector('[data-task-action=remove]').click();assert.equal(form.querySelector('[data-task-input]'),null);
    form.querySelector('[data-add-catalog=share]').click();
    form.querySelector('[data-add-catalog=share]').click();
    parameter=form.querySelectorAll('[data-task-input=share_name]')[1];
    parameter.value='Second';
    form.querySelectorAll('[data-task-action=up]')[1].click();
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const payload=f.calls.find(([u])=>u==='/api/simple/plan')[1];
    assert.equal(payload.source_kind,'template');assert.equal(Number(payload.template_id),9000);
    assert.equal(payload.name,'files-01');assert.equal(payload.manual_updates,true);
    assert.deepEqual(payload.data_disks,[{size:80,label:'Data',letter:'F'}]);
    assert.deepEqual(payload.tasks,[{id:'share',params:{share_name:'Second'}},{id:'share',params:{share_name:'Lab'}}]);
    assert.equal(payload.scriptSteps,undefined);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Windows ISO picker categorizes candidates and keeps other media browsable',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      const res=await fetch(url,opts);if(url!=='/api/simple/options')return res;
      const d=await res.json();d.destinations[0].isos=[{id:'local:iso/win2022.iso',label:'win2022.iso',windows_label:'Windows Server 2022'},
        {id:'local:iso/virtio-win-2025.iso',label:'virtio-win-2025.iso',windows_label:null},{id:'local:iso/sql2022.iso',label:'sql2022.iso',windows_label:null}];
      return {ok:true,json:async()=>d};
    };
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    assert.deepEqual([...form.elements.source.options].map(o=>o.text),['Windows Server 2022']);
    assert.match(w.document.querySelector('#simple-fields').textContent,/win2022\.iso/);
    form.elements.all_media.checked=true;form.elements.all_media.dispatchEvent(new w.Event('change'));await f.settle();
    assert.equal(form.elements.source.options.length,3);assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('opening a machine build shows progress immediately and allows a retry after failure',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    doc.querySelector('nav [data-view=create]').click();await f.settle();
    const original=w.fetch,requests=[];
    w.fetch=(url,opts)=>url==='/api/simple/options'
      ?new Promise(resolve=>requests.push(resolve)):original(url,opts);
    const card=doc.querySelector('.platform-card[data-simple=ubuntu]');
    card.click();card.click();
    assert.equal(card.getAttribute('aria-busy'),'true');
    assert.equal(card.disabled,true);
    assert.equal(requests.length,1);
    requests[0]({ok:false,status:503,json:async()=>({error:'Storage unavailable'})});await f.settle();
    assert.equal(card.hasAttribute('aria-busy'),false);
    assert.equal(card.disabled,false);
    assert.match(doc.querySelector('#notice').textContent,/Storage unavailable/);
    card.click();
    requests[1](await original('/api/simple/options'));await f.settle();
    assert.ok(doc.querySelector('#simple-dialog').open);
    assert.equal(card.hasAttribute('aria-busy'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('confirming an ISO copy allows only one submission while the job request is in flight',async()=>{
  const f=await fixture(),{w}=f,doc=w.document;
  try{
    w.openAction('upload-iso',null,'tools.iso','pve');
    const form=doc.querySelector('#action-form'),button=form.querySelector('.modal-footer button');
    const original=w.fetch,requests=[];
    w.fetch=(url,opts)=>url==='/api/jobs'&&opts.method==='POST'
      ?new Promise(resolve=>requests.push(resolve)):original(url,opts);
    button.click();form.requestSubmit();button.click();
    assert.equal(requests.length,1);
    assert.equal(button.disabled,true);
    assert.equal(button.getAttribute('aria-busy'),'true');
    requests[0]({ok:false,status:409,json:async()=>({error:'File already exists'})});await f.settle();
    assert.ok(doc.querySelector('#editor').open);
    assert.match(doc.querySelector('#form-error').textContent,/File already exists/);
    assert.equal(button.disabled,false);
    assert.equal(button.hasAttribute('aria-busy'),false);
    form.requestSubmit();
    assert.equal(requests.length,2);
    requests[1]({ok:true,json:async()=>({id:'copy-job'})});await f.settle();
    assert.equal(doc.querySelector('#editor').open,false);
    assert.equal(button.hasAttribute('aria-busy'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('ISO Library filters node files and explicitly verifies before handing the selected image to Create',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try {
    const source='local:iso/windows-server.iso',tools='local:iso/virtio-win.iso';
    const listing={node:'pve',nodes:[{node:'pve',status:'online'},{node:'other',status:'online'}],warnings:[],
      ssh_configured:true,driver_isos:[tools],files:[
        {id:source,name:'windows-server.iso',location:'proxmox',storage:'local',family:'windows',bytes:2**30},
        {id:'library:other.iso',name:'other.iso',location:'library',family:'other',bytes:1200}]};
    const fetch=w.fetch,checks=[],handoffs=[];
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/media')return {ok:true,json:async()=>listing};
      if(url==='/api/simple/media?node=other')return {ok:true,json:async()=>({...listing,node:'other',driver_isos:[],files:[]})};
      if(url==='/api/simple/media/verify'){
        checks.push(JSON.parse(opts.body));
        return {ok:true,json:async()=>({node:'pve',source,os:'windows',status:'verified',agent_iso:tools,
          checked_at:1,detail:'Media verified.',editions:[{index:1,label:'Server Standard',build:'26100',language:'en-US',compatible:true}]})};
      }
      return fetch(url,opts);
    };
    w.openSimpleMedia=(...args)=>handoffs.push(args);
    doc.querySelector('nav [data-view=media]').click();await f.settle();
    assert.equal(doc.querySelector('h1').textContent,'ISO Library');
    assert.equal(checks.length,0);
    assert.equal(doc.querySelectorAll('.media-file').length,2);
    const copy=doc.querySelector('[data-upload-file]');
    assert.equal(copy.textContent,'Copy to Proxmox storage…');
    assert.match(copy.closest('li').textContent,/Proxmate ISO folder/);
    assert.equal(doc.querySelectorAll('[data-upload-file]').length,1);
    copy.click();await f.settle();
    const form=doc.querySelector('#action-form');
    assert.ok(doc.querySelector('#editor').open);
    assert.match(form.textContent,/Copy other\.iso from the Proxmate ISO folder/);
    assert.equal(form.elements.node.value,'pve');
    assert.equal(form.elements.storage.value,'local');
    assert.equal(form.querySelector('.modal-footer button').textContent,'Copy ISO');
    assert.ok(!f.calls.some(([url,body])=>url==='/api/jobs' && body));
    doc.querySelector('#close').click();
    assert.match(doc.querySelector('[data-family=rocky]').textContent,/No candidates/);
    const search=doc.querySelector('[name=media_search]');
    search.value='not an iso';search.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.match(doc.querySelector('.media-files').textContent,/No files match/);
    search.value='';search.dispatchEvent(new w.Event('input',{bubbles:true}));
    doc.querySelector('[data-family=windows]').click();
    assert.equal(doc.querySelectorAll('.media-file').length,1);
    doc.querySelector('[data-check-group]').click();await f.settle();
    assert.deepEqual(checks,[{node:'pve',source,os:'windows',agent_iso:tools}]);
    assert.match(doc.querySelector('.media-files').textContent,/Server Standard/);
    assert.ok(doc.querySelector('[data-check-group]').disabled);
    doc.querySelector('[data-check]').click();await f.settle();
    assert.equal(checks.length,2);
    doc.querySelector('[data-use]').click();
    assert.deepEqual(handoffs,[['windows','pve',source,tools]]);
    const node=doc.querySelector('[name=media_node]');node.value='other';
    node.dispatchEvent(new w.Event('change',{bubbles:true}));await f.settle();
    assert.match(doc.querySelector('.media-files').textContent,/No ISO files/);
    assert.equal(doc.querySelector('[data-use]'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

function activityResponse(jobs, extra={}){
  const counts={all:jobs.length,active:jobs.filter(j=>['queued','waiting','running'].includes(j.status)).length,
    attention:jobs.filter(j=>['failed','interrupted','blocked'].includes(j.status)).length};
  return {ok:true,status:200,json:async()=>({jobs,counts,next_before:null,older_active:[],...extra})};
}

async function fixture(initialServer={},startAtHome=false){
  const dom=new JSDOM(fs.readFileSync('static/index.html','utf8'),{url:'http://192.0.2.2:8091',runScripts:'dangerously'});
  const w=dom.window,calls=[],errors=[];
  w.addEventListener('error',e=>errors.push(e.error));
  w.structuredClone=structuredClone;w.setInterval=()=>0;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'))};
  const server={id:'selected-server',configured:true,connected:true,url:'https://192.0.2.10:8006',username:'root@pam',ssh_fingerprint:'test-fingerprint',has_password:true,verify_tls:true,...initialServer};
  const resources=[{type:'qemu',vmid:201,node:'pve',name:'Test VM',status:'running',maxcpu:2,maxmem:4294967296}];
  const records={tasks:[{id:'install-chocolatey',name:'Install Chocolatey',platform:'windows',parameters:{},description:'Install Chocolatey'},{id:'linux-package',name:'Linux package',platform:'linux',parameters:{package:'Package name'}}],credentials:[],connections:[],groups:[],recipes:[],schedules:[]};
  const catalog={profiles:{'ubuntu-24.04':{label:'Ubuntu 24.04',user:'ubuntu'}},locales:{'en-GB':'English UK'},timezones:['GMT Standard Time']};
  w.fetch=async (url,opts={})=>{
    calls.push([url,opts.body?JSON.parse(opts.body):null,opts.headers]);let value={};
    if(url==='/api/server')value={...server};
    else if(url==='/api/server/disconnect'){server.connected=false;value={...server};}
    else if(url==='/api/server/test')value={ok:true,version:'9',nodes:['pve']};
    else if(url==='/api/session')value={csrf:'test-csrf'};
    else if(url==='/api/state')value={resources,nodes:[{node:'pve',status:'online'}],details:{pve:{storage:[{storage:'local-lvm',active:1,content:'images'},{storage:'local',active:1,content:'iso,backup'}],network:[{iface:'vmbr0',type:'bridge'}],isos:[],backups:[]}},local_isos:[],next_id:202};
    else if(url==='/api/activity')return activityResponse([]);
    else if(url==='/api/simple/resources')value=[...resources,{type:'node',node:'pve',status:'online'}];
    else if(url==='/api/simple/recipes')value=[];
    else if(url==='/api/simple/labs/features')value={tasks:[],checks:[{id:'login',label:'Guest sign-in',platform:'both',detail:'Verify guest access.'},{id:'web',label:'Website',platform:'both',detail:'Check HTTP.'}],service_prefix:'service:',max_checks:8};
    else if(url==='/api/lifecycle/state')value={families:[],versions:[],builds:[],policies:[],reports:[]};
    else if(url==='/api/lifecycle/plan')value={id:'recovery-plan',operation:'backup-restore',node:'pve',vmid:202,name:'restore-test',archive:'local:backup/vzdump-qemu-201-test.vma.zst',boot_test:true,disconnected:true,notes:[],dangerous:false};
    else if(url==='/api/lifecycle/run')value={id:'recovery-job'};
    else if(url.startsWith('/api/simple/software'))value={platforms:{'pve:201':'windows'},features:[{id:'Web-Server',name:'Web server (IIS)'}]};
    else if(url==='/api/simple/options')value={iso_setup_letters:['D','E','F'],destinations:[{node:'pve',storage:'local-lvm',iso_storage:'local',bridge:'vmbr0',management_cidr:'192.0.2.0/24',agent_iso:'local:iso/virtio.iso',storage_choices:['local-lvm'],iso_storages:['local'],bridges:['vmbr0'],driver_isos:['local:iso/virtio.iso'],isos:[{id:'local:iso/server.iso',label:'Windows Server 2025.iso',windows_label:'Windows Server 2025'}]}],local_isos:[],profiles:{'ubuntu-24.04':'Ubuntu 24.04 LTS'},features:[{id:'Web-Server',name:'Web server (IIS)'}]};
    else if(url==='/api/simple/editions')value={identity:'media-v1',editions:[{index:7,name:'Windows Server Standard',label:'Standard (Desktop Experience)',desktop:true,language:'en-US'}]};
    else if(url==='/api/simple/plan'){const d=JSON.parse(opts.body);value={id:'simple-plan',machines:Array.from({length:Number(d.count||1)},(_,i)=>({vmid:202+i,name:d.name+'-0'+(i+1),node:'pve',memory:4096,cores:2,disk:64,storage:'local-lvm',bridge:'vmbr0'})),edition:'Standard (Desktop Experience)',purpose:d.purpose,tasks:[{name:'Install Chocolatey',params:{}}],remote_access:'HTTPS WinRM',notes:[],dangerous:false};}
    else if(url==='/api/simple/run')value={jobs:[{id:'new-job'}]};
    else if(url==='/api/catalog')value=catalog;
    else if(url==='/api/provision/plan')value={steps:['Prepare VM'],notes:[]};
    else if(url==='/api/manage/plan'||url==='/api/simple/existing-plan')value={id:'reviewed-plan',operation:'tasks',targets:[resources[0]],tasks:[{name:'Install Chocolatey',params:{}}],settings:{},notes:[],snapshot_before:false,dangerous:false};
    else if(url.startsWith('/api/manage/')){const kind=url.split('/').at(-1);value=records[kind]||{id:'job'};}
    return {ok:true,status:200,json:async()=>value};
  };
  for(const asset of w.document.querySelectorAll('script[src]')){
    const url=new URL(asset.src);
    assert.equal(url.origin,w.location.origin);
    const script=w.document.createElement('script');
    script.textContent=fs.readFileSync('.'+url.pathname,'utf8');
    w.document.head.append(script);
  }
  const settle=async()=>{for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve))};
  await settle();
  if(server.connected&&!startAtHome){w.eval("view='overview';render()");await settle();}
  const build=async os=>{
    w.document.querySelector('nav [data-view="create"]').click();await settle();
    w.document.querySelector('[data-simple="'+os+'"][data-purpose="vm"]').click();await settle();
  };
  return {w,calls,errors,records,server,settle,build,close:()=>dom.window.close()};
}

test('Review now validates the machine, makes no run, and discards approval when editing',async()=>{
  const f=await fixture({},true),doc=f.w.document;
  try{
    await f.build('windows');
    const form=doc.querySelector('#simple-form'),quick=doc.querySelector('#simple-quick');
    quick.click();await f.settle();
    const plans=()=>f.calls.filter(([url])=>url==='/api/simple/plan');
    assert.equal(plans().length,0);
    form.elements.password.value='Setup-Guest#12345';
    quick.click();quick.click();await f.settle();
    assert.equal(plans().length,1);assert.deepEqual(plans()[0][1].tasks,[]);
    assert.ok(!f.calls.some(([url])=>url==='/api/manage/schedules'));
    assert.ok(doc.querySelector('#simple-fields .review-actions'));
    assert.equal(doc.activeElement.textContent,'3. Review');
    assert.equal(doc.activeElement.getAttribute('aria-current'),'step');
    assert.ok(doc.querySelector('[data-edit-step="1"]').classList.contains('skipped'));
    assert.equal(doc.querySelectorAll('#simple-steps .step-number').length,3);
    form.elements.confirmed.click();doc.querySelector('#simple-back').click();
    assert.equal(form.elements.edition.value,'7');
    form.elements.name.value='newvm';
    quick.click();await f.settle();
    assert.equal(plans().at(-1)[1].name,'newvm');
    assert.ok(!form.elements.confirmed.checked);
    assert.ok(!('confirmed' in plans().at(-1)[1]));
    doc.querySelector('[data-edit-step="1"]').click();
    form.elements.chocolatey.click();form.elements.packages.value='git';
    doc.querySelector('[data-edit-step="0"]').click();
    assert.ok(quick.hidden);
    doc.querySelector('#simple-next').click();await f.settle();
    assert.equal(form.elements.packages.value,'git');
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/run'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('script target search keeps explicit VM selections, shows hidden counts and rejects a replacement',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    w.eval("state.resources.push({type:'qemu',vmid:205,node:'pve',name:'Data 5',status:'running',tags:'mysql;lab'}, {type:'qemu',vmid:206,node:'pve',name:'offline',status:'stopped'})");
    doc.querySelector('nav [data-view=run-scripts]').click();await f.settle();
    assert.ok(doc.querySelector('[data-run-target="pve:206"]').disabled);
    const search=doc.querySelector('[data-run-target-search]');
    search.value='mysql 205';search.dispatchEvent(new w.Event('input'));
    search.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter'}));
    assert.equal(doc.activeElement.dataset.runTarget,'pve:205');
    search.value='test';search.dispatchEvent(new w.Event('input'));
    assert.match(doc.querySelector('[data-selection-count]').textContent,/1 selected.*1 hidden/);
    doc.querySelector('[data-run-target="pve:201"]').click();
    w.eval("state.resources.find(g=>g.vmid===205).name='replacement';render()");
    assert.equal(doc.querySelector('[data-selection-count]').textContent,'1 selected');
    const filter=doc.querySelector('[data-run-target-filter]');
    filter.value='selected';filter.dispatchEvent(new w.Event('change'));
    doc.querySelector('[data-clear-targets]').click();
    assert.equal(filter.value,'');assert.ok(doc.querySelector('[data-choose-run-scripts]').disabled);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

function domainCatalog(f){
  const dc={id:'windows-domain-controller',name:'Promote controller',platform:'windows',builtin:true,kind:'ansible',
    parameters:{domain_name:'Domain',dsrm_password:'Restore password'},
    input_types:{domain_name:{type:'dns_domain'},dsrm_password:{type:'password'}}};
  const join={...dc,id:'windows-domain-member',name:'Join a Windows domain',
    parameters:{domain_name:'Domain',join_user:'Join account',join_password:'Join password'},
    input_types:{domain_name:{type:'dns_domain'},join_user:{type:'domain_user'},join_password:{type:'password'}}};
  const helper={id:'example-win-join',platform:'windows',name:'Desktop helper',kind:'ansible',example:true,
    parameters:{domain:'Domain name'},body:'- name: Prepare desktop script'};
  f.records.tasks.push(dc,join,helper);
}

test('a domain step survives a change to batch size and blocks an incompatible build',async()=>{
  const f=await fixture({},true),doc=f.w.document;
  try{
    domainCatalog(f);await f.build('windows');
    const form=doc.querySelector('#simple-form'),next=doc.querySelector('#simple-next');
    form.elements.password.value='Setup-Guest#12345';next.click();await f.settle();
    form.querySelector('[data-section=scripts]').click();
    form.querySelector('[data-add-catalog=windows-domain-controller]').click();
    form.querySelector('[data-task-input=domain_name]').value='lab.example.test';
    form.querySelector('[data-task-input=dsrm_password]').value='Restore-Guest#12345';
    doc.querySelector('#simple-back').click();
    form.elements.count.value='2';next.click();await f.settle();
    assert.equal(form.querySelector('[data-task-input=domain_name]').value,'lab.example.test');
    assert.match(doc.querySelector('#simple-error').textContent,/single working VM/);
    next.click();await f.settle();
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/plan'));
    form.querySelector('[data-task-action=remove]').click();
    assert.equal(doc.querySelector('#simple-error').textContent,'');
    next.click();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/simple/plan')[1].tasks,[]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab installation keeps custom media, filters out guest tools and preserves a matching edition',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const custom={id:'local:iso/custom.iso',label:'custom.iso'},$=q=>doc.querySelector('#lab-fields '+q);
  const pack={id:'test',name:'Custom media',machines:[{key:'files',os:'windows',source:{kind:'iso',hint:custom.label},
    tasks:[],editable_tasks:[{example_id:'example-win-join'}],secret_inputs:[]}]};
  let lookups=0,tools=true;
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/labs/packs/test')return {ok:true,json:async()=>pack};
    const response=await fetch(url,opts);
    if(url==='/api/simple/options'){
      const {destinations:[dest]}=await response.json();
      dest.isos.push(custom,{id:dest.agent_iso,label:'virtio.iso'});
      if(!tools)dest.driver_isos=[];
    }
    if(url==='/api/simple/editions'){
      lookups++;
      (await response.json()).editions.push({index:6,name:'Core',label:'Core',desktop:false});
    }
    return response;
  };
  try{
    await w.eval('openSavedPack("test")');await f.settle();
    const browse=$('[data-browse-media]'),source=$('[name=source]');
    assert.ok(browse.checked);assert.equal(source.value,custom.id);
    assert.doesNotMatch(source.textContent,/virtio/);
    assert.doesNotMatch($('[name=edition]').textContent,/Core/);
    assert.equal($('[name=edition]').value,'7');
    browse.click();
    assert.equal(source.value,'');assert.equal($('[name=edition]').value,'');
    assert.doesNotMatch(source.textContent,/custom/);
    source.value='local:iso/server.iso';source.dispatchEvent(new w.Event('change'));await f.settle();
    browse.click();browse.click();await f.settle();
    assert.equal(source.value,'local:iso/server.iso');assert.equal($('[name=edition]').value,'7');
    assert.equal(lookups,2);
    tools=false;await w.eval('openSavedPack("test")');await f.settle();
    assert.ok($('.lab-location').open);assert.ok($('.lab-location a[href="/#media"]'));
    let copy;
    w.openLabDesigner=id=>{copy=id};
    $('input[type=password]').value='Example#123456';
    w.confirm=()=>false;
    doc.querySelector('#lab-steps button').click();await f.settle();assert.equal(copy,undefined);
    w.confirm=()=>true;
    doc.querySelector('#lab-steps button').click();await f.settle();assert.equal(copy,pack.id);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Windows setup flags missing guest tools before a build is reviewed',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options')Object.assign((await response.json()).destinations[0],{agent_iso:'',driver_isos:[]});
    return response;
  };
  try{
    await f.build('windows');
    const installation=doc.querySelector('#installation-details');
    assert.ok(installation.open);assert.ok(installation.querySelector('a[href="/#media"]'));
    doc.querySelector('#simple-form').elements.password.value='Build-Guest#123456';
    installation.open=false;
    doc.querySelector('#simple-quick').click();await f.settle();
    assert.ok(installation.open);assert.match(doc.querySelector('#simple-error').textContent,/VirtIO/);
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/plan'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Windows setup waits for the user to choose when no installer is labelled',async()=>{
  const f=await fixture({},true),{w}=f,fetch=w.fetch,doc=w.document;
  let lookups=0;
  w.fetch=async(url,opts)=>{
    const response=await fetch(url,opts);
    if(url==='/api/simple/options'){
      (await response.json()).destinations[0].isos=[{id:'local:iso/other.iso',label:'other.iso'}];
    }
    if(url==='/api/simple/editions')lookups++;
    return response;
  };
  try{
    await f.build('windows');
    const fields=doc.querySelector('#simple-form').elements;
    assert.equal(fields.source.value,'');assert.equal(lookups,0);
    assert.ok(doc.querySelector('#simple-quick').disabled);
    fields.source.value='local:iso/other.iso';fields.source.dispatchEvent(new w.Event('change'));await f.settle();
    assert.equal(lookups,1);assert.equal(fields.edition.value,'7');
    assert.equal(doc.querySelector('#simple-quick').disabled,false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('domain starter saves a portable design, shares the installer and reviews fresh logins separately',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch,posted=[];
  const $=q=>doc.querySelector(q), change=el=>el.dispatchEvent(new w.Event('change',{bubbles:true}));
  const json=value=>({ok:true,json:async()=>value});
  domainCatalog(f);
  w.fetch=async(url,opts={})=>{
    const data=opts.body&&JSON.parse(opts.body);
    if(data)posted.push([url,data]);
    if(url==='/api/simple/labs/packs'){
      if(!data)return json([]);
      return json({...data,id:'pack',machines:data.machines.map((m,i)=>{
        const key=i?'join_password':'dsrm_password';
        return {...m,...(i?{dns_sources:['alpha']}:{}),secret_inputs:[{key,label:key}],
          tasks:m.tasks.map(t=>({run:t.id,version:1,with:{...t.params,[key]:{prompt:key}}}))};
      })});
    }
    if(url==='/api/simple/labs/plan')return json({id:'review',name:'Study',dangerous:true,
      machines:Object.entries(data.bindings).map(([key,values],i)=>({key,after:i?['alpha']:[],plan:{
        machines:[{name:values.name,node:'pve',vmid:202+i,memory:4096,cores:2,disk:64,storage:'disks',bridge:'vmbr0'}],
        tasks:[{name:i?'Join domain':'Create domain',params:{domain_name:'study.example.test'}}],
        notes:[],edition:'Server Standard',remote_access:'HTTPS WinRM',dns_from:values.dns_from}}))});
    if(url==='/api/simple/labs/run')return json({id:'review',pack_id:'pack',name:'Study',status:'queued',
      machines:['alpha','beta'].map((key,i)=>({key,name:key,status:i?'pending':'queued',after:i?['alpha']:[],vmid:202+i,node:'pve'}))});
    return fetch(url,opts);
  };
  try{
    $('nav [data-view=create]').click();await f.settle();
    $('[data-domain-lab]').click();await f.settle();
    const form=$('#lab-form'),field=name=>form.elements.namedItem(name);
    assert.equal(doc.activeElement,field('domain_name'));
    assert.equal(field('join_mode').value,'desktop');assert.equal(field('join_user').disabled,true);
    assert.ok(!form.querySelector('input[type=password]'));
    field('controller').value='alpha';field('member').value='ALPHA';
    $('#lab-setup').click();await f.settle();
    assert.match(field('member').validationMessage,/different name/);assert.equal(posted.length,0);
    field('member').value='beta';field('member').dispatchEvent(new w.Event('input',{bubbles:true}));
    field('lab_name').value='Study';field('domain_name').value='study.example.test';
    field('join_mode').value='automatic';change(field('join_mode'));
    field('join_user').value='LabJoin';
    $('#lab-setup').click();await f.settle();
    const saved=posted[0][1];
    assert.equal(saved.name,'Study');assert.deepEqual(saved.machines.map(m=>m.after),[[],['alpha']]);
    assert.deepEqual(saved.machines[0].tasks,[{id:'windows-domain-controller',params:{domain_name:'study.example.test'}}]);
    assert.deepEqual(saved.machines[1].tasks,[{id:'windows-domain-member',params:{domain_name:'study.example.test',join_user:'LabJoin'}}]);
    assert.doesNotMatch(JSON.stringify(saved),/password|iso\/server|edition_identity/);
    assert.ok($('#lab-share-install').checked);
    assert.equal(form.querySelectorAll('[name=edition]').length,1);
    assert.equal(posted.filter(([url])=>url==='/api/simple/editions').length,1);
    assert.match($('#lab-missing').textContent,/4 fields/);
    $('#lab-missing').click();assert.equal(doc.activeElement,form.querySelector('input[type=password]'));
    $('#lab-share-install').click();await f.settle();
    assert.equal(form.querySelectorAll('[name=edition]').length,2);
    $('#lab-share-install').click();await f.settle();
    assert.equal(field('dns_from').value,'');field('dns_from').value='alpha';
    async function review(prefix){
      [...form.querySelectorAll('input[type=password]')].forEach((el,i)=>el.value=prefix+'-Fixture#1234-'+i);
      $('#lab-next').click();await f.settle();
      assert.ok(form.querySelector('.lab-review-summary'),$('#lab-error').textContent);
    }
    await review('Initial');
    const request=posted.find(([url])=>url==='/api/simple/labs/plan')[1];
    assert.equal(request.bindings.beta.dns_from,'alpha');
    assert.equal(request.bindings.alpha.edition_identity,'media-v1');
    assert.equal(request.bindings.beta.edition_identity,'media-v1');
    assert.deepEqual(request.secrets,{alpha:{password:'Initial-Fixture#1234-0',inputs:{dsrm_password:'Initial-Fixture#1234-1'}},
      beta:{password:'Initial-Fixture#1234-2',inputs:{join_password:'Initial-Fixture#1234-3'}}});
    assert.doesNotMatch(form.innerHTML,/Initial-Fixture/);
    assert.match(form.textContent,/verified IPv4 address/);assert.match(form.textContent,/4 vCPU.*8 GiB RAM.*128 GiB/);
    field('confirmed').click();$('#lab-next').click();assert.match($('#lab-error').textContent,/approve/);
    $('#lab-edit').click();await f.settle();
    assert.equal(field('dns_from').value,'alpha');
    assert.ok([...form.querySelectorAll('input[type=password]')].every(input=>!input.value));
    await review('Replacement');
    assert.ok(!field('confirmed').checked&&!field('risk_confirmed').checked);
    field('confirmed').click();field('risk_confirmed').click();
    $('#lab-next').click();$('#lab-next').click();await f.settle();
    assert.deepEqual(posted.filter(([url])=>url==='/api/simple/labs/run'),[
      ['/api/simple/labs/run',{plan_id:'review',confirmed:true,risk_confirmed:true}]]);
    assert.ok($('#lab-run'));assert.match($('#lab-run').textContent,/Updates automatically/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('copying a catalog script in place keeps its defaults and never updates the source',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch,$=q=>doc.querySelector(q);
  const body="- ansible.windows.win_file:\n    path: 'C:/{{ proxmate_inputs.folder }}'\n    state: directory";
  const item={id:'tools',name:'Tools',platform:'windows',kind:'ansible',body,
    parameters:{folder:'Folder name'},defaults:{folder:'LabTools'},input_types:{folder:{type:'text'}}};
  f.records.tasks.push(item,{...item,id:'example-tools',example:true,builtin:true},
    {...item,id:'special',builtin:true},{...item,id:'private',input_types:{folder:{type:'password'}}});
  const saves=[];
  w.fetch=async(url,opts={})=>{
    if(url==='/api/manage/tasks/check')return {ok:true,json:async()=>({valid:true})};
    if(url==='/api/manage/tasks'&&opts.body){
      const data=JSON.parse(opts.body);
      saves.push(data);
      return {ok:true,json:async()=>({...data,id:'new-copy'})};
    }
    return fetch(url,opts);
  };
  try{
    await f.build('windows');
    $('#simple-form').elements.password.value='Build-Guest#1234';
    $('#simple-next').click();await f.settle();$('[data-section=scripts]').click();
    $('.script-catalog-drawer').open=true;
    assert.equal($('[data-copy-script=special]'),null);
    assert.equal($('[data-copy-script=private]'),null);
    $('[data-copy-script=example-tools]').click();
    const form=$('#manage-form');
    assert.equal(form.elements.body.value,body);assert.equal(form.elements.name.value,'Tools (copy)');
    $('#manage-close').click();await f.settle();
    assert.equal(saves.length,0);assert.equal($('[data-script-step]'),null);
    $('[data-copy-script=tools]').click();
    assert.equal(form.querySelector('[data-field=value]').value,'LabTools');
    assert.equal(form.querySelector('[data-field=label]').value,'Folder name');
    form.querySelector('[data-field=value]').value='Custom';
    form.requestSubmit();await f.settle();
    assert.equal(saves.length,1);
    assert.equal(Object.hasOwn(saves[0],'id'),false);
    assert.equal(saves[0].body,body);assert.equal(saves[0].defaults.folder,'Custom');
    assert.equal(item.defaults.folder,'LabTools');
    assert.equal($('[data-task-input=folder]').value,'Custom');
    assert.ok($('[data-add-catalog=new-copy]'));assert.ok($('[data-add-catalog=tools]'));
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/plan'||url==='/api/simple/run'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('write an Ansible step inline, reuse it with separate inputs and continue in the full designer',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  domainCatalog(f);
  let draft,saved;
  const json=value=>({ok:true,json:async()=>value});
  const $=q=>doc.querySelector(q),edit=(input,value)=>{
    input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));
  };
  w.fetch=async(url,opts={})=>{
    if(url==='/api/manage/tasks/check')return json({valid:true});
    if(url==='/api/manage/tasks'&&opts.body){
      saved={...JSON.parse(opts.body),id:'folder'};return json(saved);
    }
    if(url==='/api/simple/labs/packs'){
      if(!opts.body)return json([]);
      draft=JSON.parse(opts.body);return json({name:draft.name,id:'lab-copy'});
    }
    return fetch(url,opts);
  };
  try{
    $('nav [data-view=labs]').click();await f.settle();
    $('[data-domain-lab]').click();await f.settle();
    const dc=$('[data-domain-machine=controller]'),member=$('[data-domain-machine=member]');
    assert.ok(!dc.querySelector('[data-add-catalog=windows-domain-member]'));
    const open=area=>area.querySelector('.script-catalog-drawer').open=true;
    open(dc);dc.querySelector('[data-write-script]').click();
    const form=$('#manage-form');
    assert.equal(form.elements.platform.value,'windows');assert.ok(form.elements.platform.disabled);
    assert.equal(form.elements.kind.value,'ansible');assert.equal($('#manage-submit').textContent,'Save & add');
    form.elements.name.value='Training folder';
    edit(form.elements.body,'- debug: {msg: "{{ proxmate_inputs.secret_token }}"}');
    assert.ok($('[data-detect-inputs]').hidden);
    assert.match($('[data-input-suggestion]').textContent,/visible in reviews/);
    edit(form.elements.body,'- ansible.windows.win_file:\n    path: "C:/{{ proxmate_inputs.folder_name }}"\n    state: directory');
    $('[data-detect-inputs]').click();
    assert.equal(form.querySelector('[data-field=label]').value,'Folder name');
    assert.equal(doc.activeElement,form.querySelector('[data-field=label]'));
    edit(form.querySelector('[data-field=value]'),'Tools');
    form.requestSubmit();await f.settle();
    assert.ok(!$('#manage-dialog').open,$('#manage-error').textContent);
    assert.deepEqual(saved.parameters,{folder_name:'Folder name'});
    const first=dc.querySelector('[data-task-input=folder_name]');
    assert.equal(first.value,'Tools');edit(first,'Admin');
    open(member);
    const search=member.querySelector('[data-script-search]');
    edit(search,'folder_name');
    search.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    const second=member.querySelector('[data-task-input=folder_name]');
    assert.equal(second.value,'Tools');edit(second,'Client');
    assert.equal(first.value,'Admin');
    $('#domain-advanced').click();await f.settle();
    assert.equal(doc.querySelectorAll('[data-choose-role]').length,2);
    assert.ok(!$('#lab-fields input[type=password]'));
    const backEdge=$('#design-machines [data-dependency]');
    backEdge.click();
    assert.ok(!backEdge.checked);assert.match($('#lab-error').textContent,/wait for each other/);
    $('#lab-next').click();await f.settle();
    assert.equal($('#lab-title').textContent,'Lab saved',$('#lab-error').textContent);
    assert.deepEqual(draft.machines.map(m=>m.tasks.map(t=>t.id)),
      [['windows-domain-controller','folder'],['example-win-join','folder']]);
    assert.deepEqual(draft.machines.map(m=>m.tasks[1].params.folder_name),['Admin','Client']);
    assert.deepEqual(draft.machines[1].after,['dc01']);
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/labs/plan'||url==='/api/simple/labs/run'));
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('guest credentials filter VM connections, preserve focus and show verification after rotation',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    f.records.credentials.push({id:'win',name:'Windows admins',platform:'windows',username:'win-admin',updated:2,has_password:true},
      {id:'ssh',name:'Linux deploy',platform:'linux',username:'svc-linux',updated:3,has_private_key:true,has_become_password:true});
    f.records.connections.push({node:'pve',vmid:201,credential_id:'win',machine_identity:'stable-id',verified_at:11000,credential_revision:2});
    doc.querySelector('[data-view="credentials"]').click();await f.settle();
    const query=doc.querySelector('#credential-query'),platform=doc.querySelector('#credential-platform'),list=doc.querySelector('#credential-list');
    assert.equal(list.querySelectorAll('.credential-entry').length,2);
    assert.match(list.textContent,/SSH key, sudo password/);
    query.value='Test VM';query.dispatchEvent(new w.Event('input'));query.focus();
    const usage=list.querySelector('.credential-usage');usage.open=true;
    assert.match(usage.textContent,/Test VM.*201.*Last verified/);
    w.eval('render()');
    assert.equal(doc.activeElement,query);
    assert.equal(list.querySelector('.credential-usage'),usage);
    assert.equal(usage.open,true);
    f.records.credentials[0].updated=4;await w.eval('loadManagement();');w.eval('render()');
    assert.match(list.textContent,/Credential changed since verification/);
    platform.value='linux';platform.dispatchEvent(new w.Event('change'));
    assert.match(list.textContent,/No matching credentials/);
    doc.querySelector('#credential-clear').click();
    list.querySelector('[data-record="ssh"][data-mg="edit-credentials"]').click();
    const fields=doc.querySelector('#manage-form').elements;
    assert.equal(fields.private_key.value,'');assert.equal(fields.ca_pem.disabled,true);
    assert.equal(fields.platform.disabled,true);
    doc.querySelector('#manage-close').click();
    doc.querySelector('[data-mg="new-credentials"]').click();
    assert.equal(fields.password.required,true);
    fields.platform.value='linux';fields.platform.dispatchEvent(new w.Event('change'));
    assert.equal(fields.password.required,false);assert.equal(fields.private_key.disabled,false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('a pinned build login can be found, used and overridden without submitting stale login fields',async()=>{
  const f=await fixture({},true),{w,records}=f,doc=w.document,original=w.fetch;
  const win={id:'lab-win',name:'Lab Administrator',username:'Administrator',platform:'windows',has_password:true};
  const linux={id:'lab-ssh',name:'Lab SSH',username:'deploy',platform:'linux',has_private_key:true,is_build_default:true};
  records.credentials.push(win,linux,{id:'ops',name:'Domain ops',platform:'windows',username:'domain-user',has_password:true});
  const changes=[];
  w.fetch=async(url,opts)=>{
    if(url==='/api/manage/credentials/defaults'&&opts?.body){
      changes.push(JSON.parse(opts.body));win.is_build_default=true;
      return {ok:true,json:async()=>({windows:win,linux})};
    }
    const response=await original(url,opts);
    if(url==='/api/simple/options')(await response.json()).build_defaults={windows:win,linux};
    return response;
  };
  try{
    doc.querySelector('nav [data-view=credentials]').click();await f.settle();
    assert.match(doc.querySelector('#build-default-cards').textContent,/Lab SSH/);
    doc.querySelector('[data-mg=build-default][data-record=windows]').click();await f.settle();
    // Chromium can deliver the preceding dialog's close event after reopening.
    doc.querySelector('#manage-dialog').dispatchEvent(new w.Event('close'));
    const picker=doc.querySelector('#manage-form').elements;
    assert.deepEqual([...picker.credential_id.options].map(o=>o.value),['',win.id]);
    picker.filter.value='missing';picker.filter.dispatchEvent(new w.Event('input'));
    assert.equal(picker.credential_id.options.length,1);
    picker.filter.value='lab';picker.filter.dispatchEvent(new w.Event('input'));picker.credential_id.value=win.id;
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.deepEqual(changes,[{platform:'windows',credential_id:win.id}]);
    assert.match(doc.querySelector('#build-default-cards').textContent,/Lab Administrator/);
    await f.build('windows');
    let fields=doc.querySelector('#simple-form').elements;
    assert.ok(doc.querySelector('#simple-dialog').open&&fields.edition.value);
    assert.equal(fields.build_credential_id.value,win.id);assert.ok(fields.password.disabled);
    fields.build_credential_id.value='';fields.build_credential_id.dispatchEvent(new w.Event('change'));
    assert.ok(!fields.password.disabled&&fields.password.required);
    fields.password.value='Separate-pass#123';
    fields.build_credential_id.value=win.id;fields.build_credential_id.dispatchEvent(new w.Event('change'));
    doc.querySelector('#simple-next').click();await f.settle();
    assert.equal(w.eval('simpleStep'),1,JSON.stringify([...doc.querySelectorAll('#simple-form :invalid')].map(x=>x.name))+doc.querySelector('#simple-error').textContent);
    doc.querySelector('#simple-next').click();await f.settle();
    assert.equal(w.eval('simpleStep'),2,doc.querySelector('#simple-error').textContent);
    const draft=f.calls.find(([url])=>url==='/api/simple/plan')[1];
    assert.equal(draft.build_credential_id,win.id);assert.ok(!('password' in draft));
    doc.querySelector('#simple-close').click();await f.settle();
    await f.build('ubuntu');fields=doc.querySelector('#simple-form').elements;
    assert.ok(fields.username.disabled);assert.equal(fields.build_credential_id.value,linux.id);
    assert.ok(!fields.github_username.disabled);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('management tabs render, secrets are blank on edit, and VM controls are available',async()=>{
  const f=await fixture(),{w}=f;
  try{
    assert.equal(f.errors.length,0);
    assert.ok(w.document.querySelector('[data-mg="connection"]'));
    w.document.querySelector('[data-view="credentials"]').click();await f.settle();
    assert.match(w.document.querySelector('h1').textContent,/credentials/i);
    w.document.querySelector('[data-mg="new-credentials"]').click();await f.settle();
    assert.ok(w.document.querySelector('#manage-dialog').open);
    assert.equal(w.document.querySelector('#manage-fields [name=password]').value,'');
    w.document.querySelector('#manage-close').click();
    assert.equal(w.document.querySelector('#manage-fields').children.length,0);
    for(const view of ['tasks','groups','recipes','schedules']){
      w.document.querySelector(`[data-view="${view}"]`).click();await f.settle();
      assert.ok(w.document.querySelector('#content h1'));
    }
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('task sequence survives parameters and review submits exact targets, then run uses plan ID',async()=>{
  const f=await fixture(),{w}=f;
  try{
    w.document.querySelector('[data-view="tasks"]').click();await f.settle();
    w.document.querySelector('[data-mg="apply"]').click();await f.settle();
    const script=w.document.querySelector('[name=library_script]');
    script.value='install-chocolatey';script.dispatchEvent(new w.Event('change'));
    w.document.querySelector('[data-add-script]').click();
    w.document.querySelector('[name=target]').checked=true;
    w.document.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const plan=f.calls.find(c=>c[0]==='/api/manage/plan')[1];
    assert.deepEqual(plan.targets,[{node:'pve',vmid:201}]);
    assert.deepEqual(plan.tasks,[{id:'install-chocolatey',params:{}}]);
    assert.match(w.document.querySelector('#manage-title').textContent,/Review/);
    w.document.querySelector('[name=confirmed]').checked=true;
    w.document.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.deepEqual(f.calls.find(c=>c[0]==='/api/manage/run')[1],{plan_id:'reviewed-plan',confirmed:true,risk_confirmed:false});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('wizard loads, preserves back navigation, and recipe save excludes setup password',async()=>{
  const f=await fixture(),{w}=f;
  try{
    await w.eval("openWizard('linux-cloud')");
    assert.ok(w.document.querySelector('#wizard').open);
    w.document.querySelector('#wizard-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.ok(w.document.querySelector('#wizard-fields [name=ssh_key]'));
    w.document.querySelector('#wizard-back').click();
    assert.ok(w.document.querySelector('#wizard-fields [name=profile]'));
    w.eval("wizard.draft.kind='windows';wizard.draft.admin_password='secret-must-not-save';wizard.draft.image_index=1;wizard.draft.accept_eula=true;wizard.draft.wipe_disk=true");
    await w.eval('saveWizardRecipe()');
    w.document.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const saved=f.calls.find(c=>c[0]==='/api/manage/recipes'&&c[1]);
    assert.ok(saved);
    assert.equal(saved[1].config.windows.admin_password,'');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('recovery and version views work; restore requires a reviewed plan',async()=>{
  const f=await fixture(),{w}=f;
  try{
    for(const view of ['versions','recovery']){
      w.document.querySelector(`[data-view="${view}"]`).click();await f.settle();
      assert.ok(w.document.querySelector('#content h1'));
    }
    w.eval("lcRestore({node:'pve',volid:'local:backup/vzdump-qemu-201-test.vma.zst'})");
    assert.equal(w.document.querySelector('[name=disconnected]').checked,true);
    assert.equal(w.document.querySelector('[name=boot_test]').checked,false);
    w.document.querySelector('[name=boot_test]').checked=true;
    w.document.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    const plan=f.calls.find(c=>c[0]==='/api/lifecycle/plan')[1];
    assert.equal(plan.archive,'local:backup/vzdump-qemu-201-test.vma.zst');
    assert.equal(plan.disconnected,true);assert.equal(plan.boot_test,true);
    w.document.querySelector('[name=confirmed]').checked=true;
    w.document.querySelector('#manage-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(f.calls.find(c=>c[0]==='/api/lifecycle/run')[1].plan_id,'recovery-plan');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('bootstrap is explicit and recipes restore bootstrap settings',async()=>{
  const f=await fixture(),{w}=f;
  try{
    await w.eval("openWizard('linux-cloud')");
    w.eval("wizard.step=2;showWizardStep()");
    assert.equal(w.document.querySelector('[name=bootstrap_enabled]').checked,false);
    w.document.querySelector('[name=bootstrap_enabled]').checked=true;
    w.document.querySelector('[name=bootstrap_enabled]').dispatchEvent(new w.Event('change'));
    assert.ok(w.document.querySelector('[name=bootstrap_snippet_storage]'));
    w.document.querySelector('[name=bootstrap_verify]').checked=true;
    w.document.querySelector('[name=bootstrap_verify]').dispatchEvent(new w.Event('change'));
    assert.equal(w.document.querySelector('[name=start]').checked,true);
    assert.ok(w.document.querySelector('[name=bootstrap_credential_id]'));
    const draft={};w.hydrateBootstrapDraft(draft,{enabled:true,snippet_storage:'local',verify:false});
    assert.equal(draft.bootstrap_enabled,true);assert.equal(draft.bootstrap_snippet_storage,'local');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('WinRM inspection shows guest commands and requires a separate enable action',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const machine={node:'pve',vmid:201,name:'Windows lab',platform:'windows',identity:'guest-a',status:'running',addresses:[],logins:[],jobs:[],connection:{}};
    const fetch=w.fetch;let enables=0;
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/machine')return {ok:true,json:async()=>machine};
      if(url==='/api/simple/machine/winrm/review')return {ok:true,json:async()=>({status:'no-listener',scope:'192.0.2.0/24',commands:'guest console instructions',plan_id:'frozen'})};
      if(url==='/api/simple/machine/winrm/run'){enables++;assert.deepEqual(JSON.parse(opts.body),{plan_id:'frozen',confirmed:true});return {ok:true,json:async()=>({id:'queued'})}}
      return fetch(url,opts);
    };
    w.document.querySelector('.machine-link').click();await f.settle();
    w.document.querySelector('#machine-winrm').click();await f.settle();
    const form=w.document.querySelector('#manage-form');
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(enables,0);assert.match(form.textContent,/192\.0\.2\.0\/24/);
    assert.equal(form.querySelector('textarea').value,'guest console instructions');
    assert.equal(form.querySelector('#manage-submit').textContent,'Enable HTTPS WinRM');
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(enables,1);assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('notifications get their own space outside the scrolling review and confirmation footer',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const styles=doc.createElement('style');
    styles.textContent=fs.readFileSync('static/style.css','utf8');
    doc.head.append(styles);
    w.eval("labStep('Review','<p>Confirm these power changes</p>','Start','',()=>{})");
    w.eval("showToast('Backup finished',{kind:'success',jobId:'backup'})");
    const host=doc.querySelector('#toasts');
    assert.equal(host.previousElementSibling,doc.querySelector('#lab-form .modal-head'));
    assert.equal(host.nextElementSibling,doc.querySelector('#lab-fields'));
    assert.equal(w.getComputedStyle(host).position,'static');
    assert.equal(host.querySelector('button').type,'button');
    doc.querySelector('#lab-close').click();await f.settle();
    assert.equal(host.parentElement,doc.body);
    assert.equal(host.nextElementSibling,doc.querySelector('main'));
    assert.equal(w.getComputedStyle(host).position,'fixed');
  }finally{f.close()}
});

test('job toasts follow builds across views without opening a log or repeating history',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const jobs=(status)=>[{id:'new',action:'simple',status,created:Date.now()/1000,target:{name:'files-01'}}];
    const observe=rows=>w.eval('observeJobs('+JSON.stringify(rows)+',"selected-server")');
    w.eval("submittedBuilds([{id:'new',name:'files-01'}])");
    observe(jobs('queued'));observe(jobs('waiting'));observe(jobs('running'));
    w.document.querySelector('[data-view="scripts"]').click();await f.settle();
    observe(jobs('succeeded'));observe(jobs('succeeded'));
    const texts=[...w.document.querySelectorAll('.toast [role=status]')].map(e=>e.textContent);
    assert.deepEqual(texts,['Build · files-01 queued','Build · files-01 started','Build · files-01 finished']);
    assert.equal(w.document.querySelector('#job-log'),null);
    w.eval('observedJobs=null');observe(jobs('succeeded'));
    assert.equal(w.document.querySelectorAll('.toast').length,0);
    const other=[{id:'failed',action:'simple',status:'failed',created:Date.now()/1000,target:{name:'vm-fail'}}];
    observe(other);
    assert.match(w.document.querySelector('.toast [role=alert]').textContent,/vm-fail failed/);
    w.document.querySelector('.toast-close').click();
    assert.equal(w.document.querySelectorAll('.toast').length,0);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('software review reconnects to its ticket and preserves the draft after a failure',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const fetch=w.fetch;let submissions=0,reads=0;
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/plan'){
        submissions++;assert.equal(opts.headers.Prefer,'respond-async');
        return {ok:true,json:async()=>({review_id:'ticket',request_id:'ref01'})};
      }
      if(url==='/api/simple/reviews/ticket'){
        reads++;if(reads===1)throw TypeError('Load failed');
        return {ok:true,json:async()=>({state:'failed',error:'Driver media is unavailable',request_id:'ref01'})};
      }
      return fetch(url,opts);
    };
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    form.elements.password.value='Test-Login#123456';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    form.elements.chocolatey.click();form.elements.packages.value='7zip';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.match(w.document.querySelector('#simple-progress').textContent,/Reconnecting/);
    assert.ok(w.document.querySelector('#simple-next').disabled);
    await new Promise(resolve=>setTimeout(resolve,1600));await f.settle();
    assert.equal(submissions,1);assert.equal(reads,2);
    assert.equal(form.elements.packages.value,'7zip');assert.equal(w.document.querySelector('#simple-next').disabled,false);
    assert.match(w.document.querySelector('#simple-error').textContent,/Driver media is unavailable.*ref01/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('fresh Windows choices survive Back and submit distinct apps and compatible settings',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const fetch=w.fetch;
    w.fetch=async(url,opts)=>{
      const r=await fetch(url,opts);if(url!=='/api/simple/options')return r;
      const data=await r.json();
      data.common_programs=[{id:'7zip',name:'7-Zip'},{id:'git',name:'Git'}];
      data.windows_settings=[{id:'explorer',name:'Show extensions',desktop:true},
        {id:'console-sign-in',name:'Sign in once',advanced:true,vm_only:true}];
      return {ok:true,json:async()=>data};
    };
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    const next=async()=>{form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle()};
    form.elements.password.value='Example-Windows#123';
    await next();
    assert.equal(form.querySelectorAll('[name=windows_setting]:checked,[name=common_program]:checked').length,0);
    form.querySelector('[value=explorer]').checked=true;form.querySelector('[value="7zip"]').checked=true;
    form.elements.chocolatey.click();form.elements.packages.value='7ZIP, git';form.elements.rdp.checked=true;
    w.document.querySelector('#simple-back').click();await f.settle();
    await next();
    assert.ok(form.querySelector('[value=explorer]').checked && form.querySelector('[value="7zip"]').checked && form.elements.rdp.checked);
    w.document.querySelector('#simple-back').click();await f.settle();
    form.elements.purpose.value='template';form.elements.purpose.dispatchEvent(new w.Event('change'));await f.settle();
    await next();assert.equal(form.querySelector('[value=console-sign-in]'),null);
    await next();
    const plan=f.calls.find(([url])=>url==='/api/simple/plan')[1];
    assert.deepEqual(plan.windows_settings,['explorer']);
    assert.deepEqual(plan.tasks.map(t=>[t.id,t.params.package]),[['install-chocolatey',undefined],['chocolatey-package','7zip'],['chocolatey-package','git']]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});


test('Chocolatey gates custom package entry and excludes disabled IDs from review',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    await f.build('windows');
    const form=w.document.querySelector('#simple-form'),fields=form.elements;
    const next=async()=>{form.querySelector('#simple-next').click();await f.settle()};
    fields.password.value='Example-Windows#123';
    await next();form.querySelector('[data-section=apps]').click();
    const badge=()=>form.querySelector('[data-section=apps] .section-count');
    assert.ok(fields.packages.disabled);
    const catalog=form.querySelector('.package-help a');
    assert.equal(catalog.href,'https://community.chocolatey.org/packages');assert.equal(catalog.target,'_blank');
    fields.chocolatey.click();assert.equal(fields.packages.disabled,false);
    fields.packages.value='7zip';fields.packages.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(badge().textContent,'2');
    fields.chocolatey.click();assert.ok(fields.packages.disabled);assert.ok(badge().hidden);
    form.querySelector('#simple-back').click();await next();
    assert.ok(fields.packages.disabled);assert.equal(fields.packages.value,'7zip');
    fields.chocolatey.click();assert.equal(fields.packages.value,'7zip');
    fields.chocolatey.click();await next();
    const plan=f.calls.find(([url])=>url==='/api/simple/plan')[1];
    assert.equal(plan.packages,'');assert.deepEqual(plan.tasks,[]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('software categories keep choices and bulk controls respect edition and scope',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const original=w.fetch;
    w.fetch=async(url,options)=>{
      const r=await original(url,options),data=await r.json();
      if(url==='/api/simple/options')Object.assign(data,{
        windows_settings:[{id:'openssh',name:'OpenSSH'},{id:'explorer',name:'Explorer',desktop:true},{id:'disable-firewall',name:'Firewall',advanced:true}],
        common_programs:[{id:'git',name:'Git'},{id:'microsoft-windows-terminal',name:'Terminal'}]});
      if(url==='/api/simple/editions')Object.assign(data.editions[0],{desktop:false,build:'17763'});
      return {...r,json:async()=>data};
    };
    await f.build('windows');
    const form=w.document.querySelector('#simple-form'),click=s=>form.querySelector(s).click();
    form.elements.password.value='Test-windows#1234';
    const next=async()=>{form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle()};
    await next();
    click('#software-settings [data-select-group=all]');
    assert.ok(form.elements.rdp.checked && form.querySelector('[value=openssh]').checked);
    assert.ok(form.querySelector('[value=explorer]').disabled);
    assert.equal(form.querySelector('[value=disable-firewall]').checked,false);
    assert.equal(form.elements.manual_updates.checked,false);
    form.querySelector('.software-sensitive summary').click();
    click('.software-sensitive [data-select-group=all]');
    assert.ok(form.elements.manual_updates.checked && form.querySelector('[value=disable-firewall]').checked);
    click('.software-sensitive [data-select-group=none]');
    assert.equal(form.elements.manual_updates.checked,false);assert.equal(form.querySelector('[value=disable-firewall]').checked,false);
    assert.ok(form.elements.rdp.checked && form.querySelector('[value=openssh]').checked);
    click('.software-sensitive [data-select-group=all]');
    click('[data-section=apps]');assert.ok(form.querySelector('#software-settings').hidden);
    click('#software-apps [data-select-group=all]');
    assert.ok(form.querySelector('[value=git]').checked);
    assert.equal(form.querySelector('[value=microsoft-windows-terminal]').checked,false);
    click('[data-section=settings]');click('#software-settings [data-select-group=none]');
    assert.equal(form.querySelector('[value=openssh]').checked,false);
    assert.equal(form.querySelector('[data-section=apps] .section-count').textContent,'1');
    await next();const plan=f.calls.find(([u])=>u==='/api/simple/plan')[1];
    assert.deepEqual(plan.windows_settings,['disable-firewall']);assert.ok(plan.manual_updates);assert.equal(plan.tasks.at(-1).params.package,'git');
  }finally{f.close()}
});

test('Ansible input rows preserve existing settings and validate additions before saving',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const example={id:'example-folder',name:'Folder',platform:'windows',kind:'ansible',example:true,
      body:"- ansible.windows.win_file:\n    path: 'C:/{{ proxmate_inputs.name }}'\n    state: directory",
      parameters:{name:'Folder name'},defaults:{name:'LabTools'}};
    f.records.tasks.push(example);
    const original=w.fetch;let saved;
    w.fetch=async(url,opts)=>{
      if(url==='/api/manage/tasks/check')return {ok:true,json:async()=>({valid:true})};
      if(url==='/api/manage/tasks'&&opts?.body)saved=JSON.parse(opts.body);
      return original(url,opts);
    };
    doc.querySelector('[data-view=scripts]').click();await f.settle();
    doc.querySelector('[data-record=example-folder][data-mg=edit-tasks]').click();
    const form=doc.querySelector('#manage-form'),grid=form.querySelector('.script-inputs');
    const rows=grid.querySelector('[data-input-rows]'),add=grid.querySelector('[data-add-input]');
    const field=(row,part)=>row.querySelector('[data-field='+part+']');
    const set=(input,value)=>{input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}))};
    assert.deepEqual([...rows.firstElementChild.querySelectorAll('input')].map(i=>i.value),['name','Folder name','LabTools']);
    add.click();
    const second=rows.lastElementChild,key=field(second,'key'),label=field(second,'label'),value=field(second,'value');
    assert.equal(doc.activeElement,key);
    for(const bad of ['Bad','folder name','a-b','9name']){
      set(key,bad);assert.ok(key.validity.patternMismatch);assert.ok(key.nextElementSibling.textContent);
    }
    set(key,'name');assert.match(key.validationMessage,/unique/);
    set(label,'   ');assert.ok(label.validity.customError);
    set(label,'Second folder | optional');set(value,'two words');assert.ok(value.validity.patternMismatch);
    form.requestSubmit();await f.settle();assert.equal(saved,undefined);
    form.elements.kind.value='powershell';form.elements.kind.dispatchEvent(new w.Event('change'));
    assert.ok(grid.hidden && grid.disabled && form.checkValidity());
    form.elements.kind.value='ansible';form.elements.kind.dispatchEvent(new w.Event('change'));
    set(key,'second_name2');set(value,'A_2.3+tag@lab:1-ok');assert.ok(value.checkValidity());
    set(value,'');assert.ok(form.checkValidity());
    for(let i=rows.children.length;i<20;i++)add.click();
    assert.ok(add.disabled);
    while(rows.children.length>2)rows.lastElementChild.querySelector('[data-remove-input]').click();
    assert.ok(!add.disabled);
    form.requestSubmit();await f.settle();
    assert.deepEqual(saved.parameters,{name:'Folder name',second_name2:'Second folder | optional'});
    assert.deepEqual(saved.defaults,{name:'LabTools'});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('typed library inputs round trip from editor to the operations review',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const record={id:'typed',name:'Typed script',platform:'windows',kind:'ansible',body:'- ansible.windows.win_file: {}',
      parameters:{action:'Action',enabled:'Enable',letter:'Free drive letter'},
      input_types:{action:{type:'choice',choices:['start','stop']},enabled:{type:'boolean'},letter:{type:'drive'}},
      defaults:{action:'start',enabled:'false',letter:'D'}};
    f.records.tasks.push(record);
    f.records.connections.push({node:'pve',vmid:201,platform:'windows'});
    const original=w.fetch;let saved;
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/drive-letters')return {ok:true,json:async()=>({occupied:['C','D']})};
      if(url==='/api/manage/tasks/check')return {ok:true,json:async()=>({valid:true})};
      if(url==='/api/manage/tasks' && opts?.body)saved=JSON.parse(opts.body);
      return original(url,opts);
    };
    doc.querySelector('[data-view=scripts]').click();await f.settle();
    doc.querySelector('[data-record=typed][data-mg=edit-tasks]').click();
    const form=doc.querySelector('#manage-form');
    assert.deepEqual([...form.querySelectorAll('[data-input-type]')].map(el=>el.value),['choice','boolean','drive']);
    form.requestSubmit();await f.settle();
    assert.deepEqual(saved.input_types,record.input_types);assert.deepEqual(saved.defaults,record.defaults);
    doc.querySelector('[data-simple-task=typed]').click();form.querySelector('[name=target]').click();
    form.requestSubmit();await f.settle();
    const param=k=>form.querySelector('[data-run-param='+k+']');
    assert.equal(param('action').tagName,'SELECT');param('action').value='stop';
    assert.equal(param('enabled').type,'checkbox');param('enabled').click();
    assert.ok(param('letter').querySelector('[value=D]').disabled);assert.equal(param('letter').value,'');
    param('letter').value='G';form.requestSubmit();await f.settle();
    const request=f.calls.find(([url])=>url==='/api/simple/existing-plan')[1];
    assert.deepEqual(request.tasks,[{id:'typed',params:{action:'stop',enabled:'true',letter:'G'}}]);
  }finally{f.close()}
});

test('a gateway reachability error points to the reported guest port and firewall',async()=>{
  const {outputFiles}=await require('esbuild').build({
    entryPoints:['editor/remote.mjs'],bundle:true,format:'iife',write:false
  });
  const {window:w}=new JSDOM(fs.readFileSync('static/remote.html','utf8'),{
    url:'http://lab.test/static/remote.html#kind=rdp&identity=current&vmid=201&node=pve&server=test',
    runScripts:'outside-only',pretendToBeVisual:true
  });
  try{
    w.TextDecoder=TextDecoder;
    w.HTMLCanvasElement.prototype.getContext=()=>({save(){},restore(){},setTransform(){},drawImage(){}});
    const calls=[];
    w.fetch=async (path,options)=>{
      if(path==='/api/session')return Response.json({csrf:'demo'});
      if(path==='/api/simple/machine')return Response.json({identity:'current',status:'running',platform:'windows',logins:[]});
      calls.push([path,JSON.parse(options.body)]);
      if(path==='/remote/open')return Response.json({channel:'demo',host:'192.0.2.20',port:3391});
      if(path==='/remote/read')return new Response('5.error,11.Unreachable,3.519;');
      return new Response(null,{status:204});
    };
    w.eval(outputFiles[0].text);
    await new Promise(resolve=>setImmediate(resolve));
    const doc=w.document;
    assert.deepEqual(calls,[['/remote/prepare',{kind:'rdp',identity:'current',node:'pve',vmid:201}]]);
    doc.querySelector('#user').value='tester';
    doc.querySelector('#password').value='example';
    doc.querySelector('#start').click();
    await new Promise(resolve=>setImmediate(resolve));
    const error=doc.querySelector('#error').textContent;
    assert.match(error,/192\.0\.2\.20.*3391.*firewall/i);
    assert.doesNotMatch(error,/certificate/i);
    assert.equal(doc.querySelector('#password').value,'');
  }finally{w.close()}
});

test('Inventory Connect checks each running VM and opens a browser tab without guest credentials',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  let kind='rdp';
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/machine')return {ok:true,json:async()=>({name:'Test VM',status:'running',identity:'current',addresses:[{host:'192.0.2.20'}]})};
    if(url==='/api/simple/machine/remote-access'){
      assert.deepEqual(JSON.parse(opts.body),{node:'pve',vmid:201,identity:'current'});
      return {ok:true,json:async()=>({kind,host:'192.0.2.20',port:kind==='rdp'?3391:22})};
    }
    return original(url,opts);
  };
  try{
    for(kind of ['rdp','ssh',null]){
      doc.querySelector('[data-remote="pve:201"]').click();await f.settle();
      const menu=doc.querySelector('#connect-menu'),link=menu.querySelector('a.primary');
      assert.equal(menu.open,true);
      assert.ok(menu.querySelector('a[href*="console=kvm"]'));
      const display=menu.querySelector('a[href^="/static/console.html"]');
      assert.equal(display.target,'_blank');
      assert.deepEqual(Object.fromEntries(new URLSearchParams(display.hash.slice(1))),{
        server:'selected-server',node:'pve',vmid:'201',identity:'current'});
      if(kind){
        assert.equal(link.target,'_blank');
        assert.equal(link.pathname,'/static/remote.html');
        assert.deepEqual(Object.fromEntries(new URLSearchParams(link.hash.slice(1))),{
          server:'selected-server',node:'pve',vmid:'201',identity:'current',kind});
        assert.equal(menu.querySelector('#connect-options button').textContent,kind==='rdp'?'Download RDP file':'Copy SSH command');
        const slot=doc.createElement('span');
        slot.id='machine-remote';
        doc.body.append(slot);
        w.machineRemote(kind,{node:'pve',vmid:201,identity:'current'},'selected-server','Test VM');
        const action=slot.querySelector('a.button-link');
        assert.equal(action.href,link.href);
        assert.equal(action.matches('.primary,.console-link'),false);
        slot.remove();
      }else assert.equal(link,null);
      menu.close();
    }
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('completed build shortcuts resolve the original job again before exporting a connection',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    let details,blob,filename;
    const original=w.fetch;
    w.fetch=async(url,opts)=>{
      if(url==='/api/simple/machine/remote-access'){
        details=JSON.parse(opts.body);
        return {ok:true,json:async()=>({kind:'rdp',host:'2001:db8::9',port:3391})};
      }
      return original(url,opts);
    };
    w.URL.createObjectURL=b=>{blob=b;return 'blob:rdp'};w.URL.revokeObjectURL=()=>{};
    w.HTMLAnchorElement.prototype.click=function(){filename=this.download};
    w.eval("selectNotifications(serverInfo.id);announceJobs([{action:'simple',id:'done',server_id:serverInfo.id,remote_kind:'rdp',target:{node:'pve',vmid:201,name:'demo'}}],'succeeded')");
    const button=doc.querySelector('.toast-remote-actions button');assert.equal(button.textContent,'Open desktop');
    button.click();await f.settle();
    assert.deepEqual(details,{node:'pve',vmid:201,job_id:'done'});assert.equal(filename,'demo.rdp');
    const text=await new Promise(resolve=>{const reader=new w.FileReader();reader.onload=()=>resolve(reader.result);reader.readAsText(blob)});
    assert.match(text,/full address:s:\[2001:db8::9\]:3391\r\n/);assert.doesNotMatch(text,/password|username/i);
  }finally{f.close()}
});

test('a saved build asks for fresh credentials and reviews before it queues',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const recipe={name:'Lab Windows',id:'saved',os:'windows',purpose:'vm',source_kind:'iso',password_login:true};
  w.fetch=async(url,opts)=>url==='/api/simple/recipes'?{ok:true,json:async()=>[recipe]}:fetch(url,opts);
  try{
    doc.querySelector('nav [data-view=create]').click();await f.settle();
    doc.querySelector('#saved-builds button').click();await f.settle();
    const fields=doc.querySelector('#manage-form').elements;
    assert.equal(fields.password.value,'');assert.equal(fields.name.value,'');
    fields.password.value='Fresh-Password#123';fields.name.value='win-copy';
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.equal(doc.querySelector('#manage-title').textContent,'Review new VM');
    assert.deepEqual(f.calls.find(([url])=>url==='/api/simple/plan')[1],{
      name:'win-copy',password:'Fresh-Password#123',reuse:{recipe_id:'saved'}});
    assert.equal(f.calls.some(([url])=>url==='/api/simple/run'),false);
    fields.confirmed.checked=true;
    doc.querySelector('#manage-back').click();await f.settle();
    assert.equal(fields.name.value,'win-copy');assert.equal(fields.password.value,'');
    fields.name.value='edited-vm';fields.password.value='Changed-Password#123';
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.ok(!fields.confirmed.checked&&fields.confirmed.required);
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.ok(!f.calls.some(([url])=>url==='/api/simple/run'));
    fields.confirmed.checked=true;doc.querySelector('#manage-submit').click();await f.settle();
    assert.equal(f.calls.filter(([url])=>url==='/api/simple/run').length,1);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('failed job offers the frozen remainder and warns before retrying a started task',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  w.fetch=async(url,opts)=>{
    if(url==='/api/jobs/failed')return {ok:true,json:async()=>({id:'failed',status:'failed',action:'manage',log:'Failed',
      task_recovery:{server_id:'selected-server',targets:[{name:'ci-box',target:'pve:201',completed:1,remaining:2,next_task:'Configure tools',started:true}]}})};
    if(url==='/api/simple/recovery/plan')return {ok:true,json:async()=>({id:'retry-plan',dangerous:true,
      recovery:{started:true},targets:[{name:'ci-box',guest_host:'192.0.2.8',credential_name:'VM login'}],
      tasks:[{name:'Configure tools',params:{}},{name:'Check service',params:{}}]})};
    return fetch(url,opts);
  };
  try{
    w.eval("openJobLog('failed')");await f.settle();
    assert.match(doc.querySelector('.job-followups').textContent,/1 completed · 2 remaining/);
    doc.querySelector('.job-followups button').click();await f.settle();
    assert.match(doc.querySelector('#manage-fields').textContent,/may have changed the guest/);
    assert.deepEqual([...doc.querySelectorAll('#manage-fields li')].map(el=>el.textContent.trim()),['Configure tools','Check service']);
    assert.equal(f.calls.some(([url])=>url==='/api/manage/run'),false);
    const fields=doc.querySelector('#manage-form').elements;
    fields.confirmed.checked=true;fields.risk_confirmed.checked=true;
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.deepEqual(f.calls.find(([url])=>url==='/api/manage/run')[1],{plan_id:'retry-plan',confirmed:true,risk_confirmed:true});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('editor checks drafts, keeps an invalid copy open, and saves a corrected copy',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    const original=w.fetch;let saved=null;
    const example={id:'example-ps',example:true,name:'Starter',platform:'linux',kind:'powershell',body:'Write-Output ok',parameters:{}};
    f.records.tasks.push(example);
    w.fetch=async(u,o)=>{
      if(u==='/api/manage/tasks/check')return {ok:true,json:async()=>JSON.parse(o.body).body==='if ('?
        {valid:false,line:1,column:4,message:'Unexpected PowerShell syntax'}:{valid:true}};
      if(u==='/api/manage/tasks'&&o?.body)saved=JSON.parse(o.body);
      return original(u,o);
    };
    w.document.querySelector('[data-view=scripts]').click();await f.settle();
    w.document.querySelector('[data-record=example-ps][data-mg=edit-tasks]').click();
    const form=w.document.querySelector('#manage-form');
    assert.equal(form.elements.kind.value,'powershell');
    assert.equal(form.elements.body.value,example.body);
    assert.equal(w.document.querySelector('#manage-submit').textContent,'Save copy');
    form.elements.body.value='if (';
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(saved,null);assert.ok(w.document.querySelector('#manage-dialog').open);
    assert.match(form.querySelector('[data-check-result]').textContent,/Line 1, column 4/);
    form.elements.body.value='Get-Date';
    form.elements.body.dispatchEvent(new w.Event('input',{bubbles:true}));
    form.querySelector('[data-check]').click();await f.settle();assert.equal(form.querySelector('[data-check-result]').textContent,'Syntax OK');
    form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    assert.equal(saved.id,undefined);assert.equal(saved.body,'Get-Date');assert.equal(example.body,'Write-Output ok');
  }finally{f.close()}
});


test('ISO disk letters exclude setup DVDs and letters selected by another disk',async()=>{
  const f=await fixture({},true),{w}=f;
  try{
    w.eval("state.resources.push({type:'qemu',template:1,node:'pve',vmid:9000,name:'Server template'})");
    await f.build('windows');
    const form=w.document.querySelector('#simple-form');
    const field=i=>form.elements['disk_letter_'+i];
    const option=(i,value)=>[...field(i).options].find(o=>o.value===value);
    const set=(el,value)=>{el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}))};
    form.querySelector('#add-data-disk').click();form.querySelector('#add-data-disk').click();
    assert.deepEqual([...field(0).options].filter(o=>o.disabled).map(o=>o.value),['D','E','F']);
    assert.equal(field(0).value,'');set(field(0),'G');
    assert.ok(option(1,'G').disabled && !option(0,'G').disabled && !option(1,'').disabled);
    set(field(0),'');assert.equal(option(1,'G').disabled,false);
    set(form.elements.source_kind,'template');await f.settle();
    assert.equal(option(1,'E').disabled,false);
    set(field(1),'E');set(form.elements.source_kind,'iso');await f.settle();
    assert.ok(option(1,'E').disabled && !field(1).checkValidity());
    assert.match(field(1).validationMessage,/setup DVDs/);
    set(field(1),'');assert.ok(field(1).checkValidity());
  }finally{f.close()}
});

test('exporting guided and saved lab builds downloads the reviewed sources and chosen prerequisites',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch,exports=[];
  const recipes=[{id:'storage-recipe',name:'Storage',os:'ubuntu'},{id:'web-recipe',name:'Web',os:'ubuntu'}];
  let downloaded='';
  w.URL.createObjectURL=()=>'blob:lab';w.URL.revokeObjectURL=()=>{};
  w.HTMLAnchorElement.prototype.click=function(){downloaded=this.download};
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/labs/export'){
      exports.push({data:JSON.parse(opts.body),headers:opts.headers});
      return {ok:true,blob:async()=>new w.Blob(['lab'])};
    }
    if(url==='/api/simple/recipes')return {ok:true,json:async()=>recipes};
    if(url==='/api/jobs/finished')return {ok:true,json:async()=>({id:'finished',action:'simple',server_id:f.server.id,
      target:{name:'from-job'},reusable_build:{},updated:1,status:'succeeded',log:'Done'})};
    return original(url,opts);
  };
  try{
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    doc.querySelector('#lab-export').click();await f.settle();
    doc.querySelectorAll('#lab-fields input').forEach(input=>input.click());
    doc.querySelector('#lab-next').click();await f.settle();
    doc.querySelector('#lab-form [name=name]').value='Shared lab';
    doc.querySelectorAll('#lab-fields [name=key]')[0].value='files';
    doc.querySelectorAll('#lab-fields fieldset')[1].querySelector('[data-after="0"]').click();
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(exports[0].data,{name:'Shared lab',machines:[
      {key:'files',recipe_id:'storage-recipe',after:[]},{key:'web',recipe_id:'web-recipe',after:['files']}]});
    assert.equal(exports[0].headers['X-CSRF-Token'],'test-csrf');
    assert.equal(exports[0].headers['X-Proxmate-Server'],f.server.id);
    assert.equal(downloaded,'Shared-lab.zip');
    w.eval("openJobLog('finished')");await f.settle();
    [...doc.querySelectorAll('.job-followups button')].find(b=>b.textContent==='Export lab').click();
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(exports[1].data,{name:'from-job',machines:[{key:'from-job',job_id:'finished',after:[]}]});
    doc.querySelector('#close').click();
    await f.build('windows');
    const wizard=doc.querySelector('#simple-form');
    wizard.elements.name.value='server';wizard.elements.count.value='2';wizard.elements.password.value='Fresh-Password#123';
    wizard.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    wizard.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));await f.settle();
    [...wizard.querySelectorAll('button')].find(b=>b.textContent==='Export lab').click();
    doc.querySelector('#lab-form [name=name]').value='Batch';
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(exports[2].data,{name:'Batch',machines:[
      {key:'server-01',plan_id:'simple-plan',machine_name:'server-01',after:[]},
      {key:'server-02',plan_id:'simple-plan',machine_name:'server-02',after:[]}]});
    assert.equal(doc.querySelector('#simple-dialog').open,true);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('import inspects scripts, maps local media and secrets, then confirms one frozen lab and follows its jobs',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch,requests=[];
  const script='- name: <img src=x>\n  ansible.builtin.file:\n    path: /opt/tools\n    state: directory\n';
  const edition='Standard (Desktop Experience)';
  const pack={id:'imported',name:'Pair',scripts:{'tasks/tools.yml':script},machines:[
    {key:'seed',os:'windows',after:[],settings:{},source:{kind:'iso',hint:'Windows Server 2025.iso',edition},tasks:[
      {run:'windows-domain-controller',version:1,with:{dsrm_password:{prompt:'password'}}}],secret_inputs:[{key:'password',label:'Restore password'}]},
    {key:'worker',os:'ubuntu',after:['seed'],settings:{key_login:true},source:{kind:'cloud'},tasks:[{file:'tasks/tools.yml'}],secret_inputs:[]}]};
  const machines=pack.machines.map((m,i)=>({key:m.key,after:m.after,plan:{machines:[{vmid:202+i,name:m.key,node:'pve',
    memory:4096,cores:2,disk:32,storage:'local-lvm',bridge:'vmbr0'}],source:{value:i?'ubuntu-24.04':'local:iso/server.iso'},iso_storage:'local',
    edition:i?'Ubuntu':edition,purpose:'vm',tasks:[],notes:[]}}));
  const review={id:'frozen',name:'Pair',dangerous:true,machines};
  const run={id:'deployment',name:'Pair',status:'queued',created:1,machines:machines.map((m,i)=>({...m.plan.machines[0],key:m.key,after:m.after,job_id:'job-'+i,status:i?'pending':'queued'}))};
  const badZip=()=>({ok:false,status:400,json:async()=>({error:'Invalid ZIP'})});
  let valid=false;
  w.fetch=async(url,opts={})=>{
    if(!url.startsWith('/api/simple/labs/'))return original(url,opts);
    requests.push([url,opts.body?JSON.parse(opts.body):null]);
    const json=value=>({ok:true,json:async()=>value});
    if(url.endsWith('/import'))return valid?json(pack):badZip();
    if(url.endsWith('/plan'))return json(review);
    if(url.endsWith('/run')||url.endsWith('/runs/deployment'))return json(run);
    return json([]);
  };
  try{
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    doc.querySelector('#lab-import').click();
    const file=doc.querySelector('#lab-fields [type=file]'),upload=()=>doc.querySelector('#lab-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    Object.defineProperty(file,'files',{value:[new w.File(['portable zip'],'lab.zip')]});
    upload();await f.settle();
    assert.match(doc.querySelector('#lab-error').textContent,/Invalid ZIP/);
    valid=true;upload();await f.settle();
    assert.equal(requests.find(([url])=>url.endsWith('/import'))[1].archive,Buffer.from('portable zip').toString('base64'));
    assert.equal(doc.querySelectorAll('#lab-fields [data-machine-index]').length,2);
    assert.equal(doc.querySelector('#lab-fields pre').textContent,script);assert.equal(doc.querySelector('#lab-fields img'),null);
    assert.match(doc.querySelector('#lab-fields').textContent,/Starts after seed/);
    assert.equal(doc.querySelector('#lab-fields [name=edition]').value,'7');
    const machine=doc.querySelector('#lab-fields [data-machine-index]'),login=machine.querySelector('[name=password]'),prompt=machine.querySelector('[data-prompt=password]');
    assert.equal(login.type,'password');assert.equal(login.value,'');assert.equal(prompt.type,'password');
    login.value='Fresh-Guest#123';prompt.value='Domain-Recovery#123';
    doc.querySelector('#lab-fields [name=github_username]').value='sample-user';
    doc.querySelector('#lab-next').click();await f.settle();
    const plan=requests.find(([url])=>url.endsWith('/plan'))[1];
    assert.deepEqual(plan.secrets,{seed:{password:'Fresh-Guest#123',inputs:{password:'Domain-Recovery#123'}},worker:{github_username:'sample-user'}});
    assert.deepEqual(plan.bindings.seed,{name:'seed',node:'pve',storage:'local-lvm',iso_storage:'local',bridge:'vmbr0',
      source:'local:iso/server.iso',edition:'7',agent_iso:'local:iso/virtio.iso',management_cidr:'192.0.2.0/24',edition_identity:'media-v1'});
    assert.equal(doc.querySelector('#lab-title').textContent,'Review Pair');
    assert.equal(doc.querySelector('#lab-fields [type=password]'),null);
    assert.doesNotMatch(doc.querySelector('#lab-fields').innerHTML,/Fresh-Guest|Domain-Recovery/);
    doc.querySelector('#lab-next').click();await f.settle();
    assert.equal(requests.some(([url])=>url.endsWith('/run')),false);
    doc.querySelectorAll('#lab-fields [type=checkbox]').forEach(b=>b.click());
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(requests.find(([url])=>url.endsWith('/run'))[1],{plan_id:'frozen',confirmed:true,risk_confirmed:true});
    assert.match(doc.querySelector('#lab-run').textContent,/Waiting for prerequisites/);
    run.status='failed';run.machines[0].status='failed';run.machines[1].status='blocked';
    Object.defineProperty(doc,'hidden',{value:false});
    await w.eval('pollDashboard()');
    assert.match(doc.querySelector('#lab-run').textContent,/Prerequisite did not succeed/);
    assert.equal(doc.querySelectorAll('#lab-run button[data-log]').length,2);
    assert.equal(w.localStorage.length,0);assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab tools confirm an exact expiry separately and allow cancellation without queuing a build',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const run={id:'demo',name:'Demo',pack_id:'setup',status:'succeeded',server_id:f.server.id,machines:[
    {key:'dc',name:'dc01',node:'pve',vmid:210,status:'succeeded',mode:'create',after:[],owned:true},
    {key:'tools',name:'tools',node:'pve',vmid:201,status:'succeeded',mode:'existing',after:['dc'],owned:false}]};
  const path='/api/simple/labs/runs/demo',calls=[];
  const timer={id:'pending',label:'Expire and delete Demo',enabled:true,due:1900000000};
  let scheduled=false;
  w.fetch=async(url,opts)=>{
    const reply=data=>({ok:true,json:async()=>data});
    if(url===path)return reply({...run,expires_at:scheduled?timer.due:null});
    if(url===path+'/maintenance')return reply({server_id:f.server.id,run_id:run.id,timers:scheduled?[timer]:[],checkpoints:[]});
    if(url===path+'/maintenance/plan'){
      const data=JSON.parse(opts.body);
      assert.deepEqual(data,{operation:'expire-lab',after_hours:4});
      const machines=run.machines.map(m=>({...m,action:m.owned?'expire-lab':'existing'})).reverse();
      return reply({...data,id:'frozen',machines,name:'Demo',dangerous:true,confirmation:'Demo',due:timer.due,server_id:f.server.id,run_id:run.id});
    }
    if(url===path+'/maintenance/run'||url==='/api/simple/timers/cancel'){
      calls.push(JSON.parse(opts.body));scheduled=url.endsWith('/run');return reply({timer});
    }
    return fetch(url,opts);
  };
  try{
    const el=s=>doc.querySelector(s),click=async s=>{el(s).click();await f.settle()};
    await w.eval("openLabRun('demo')");
    await click('[data-lab-tools]');await click('[data-new-timer]');
    const choice=el('#lab-fields [name=operation]');
    assert.equal(choice.value,'auto-shutdown');choice.value='expire-lab';choice.dispatchEvent(new w.Event('change'));
    assert.equal(el('[data-effect]').hidden,false);
    await click('#lab-next');
    assert.match(el('.lab-power-review').textContent,/Existing VM · untouched/);
    el('#lab-fields [name=confirmation]').value='wrong';
    await click('#lab-next');assert.equal(calls.length,0);
    el('#lab-fields [name=confirmation]').value='Demo';
    await click('#lab-next');assert.equal(calls.length,0);
    await click('#lab-fields [name=risk_confirmed]');await click('#lab-next');
    assert.deepEqual(calls,[{plan_id:'frozen',confirmed:true,risk_confirmed:true,confirmation:'Demo'}]);
    await click('#lab-next');
    assert.match(el('.lab-due-delete').textContent,/Deletes/);
    await click('[data-lab-tools]');await click('[data-cancel-lab-timer]');await click('#lab-next');
    assert.deepEqual(calls[1],{id:'pending',confirmed:true});
    assert.equal(el('[data-cancel-lab-timer]'),null);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab power preview preserves order, requires confirmation and ignores stale or mismatched deployments',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const run={name:'Small lab',id:'sample',created:1,status:'succeeded',server_id:f.server.id,
    machines:['db','tools','web'].map((key,i)=>({key,name:key,node:'pve',vmid:201+i,after:[],status:'succeeded',
      mode:i===1?'existing':'create',owned:i!==1,job_id:'job-'+i}))};
  const path='/api/simple/labs/runs/sample',submissions=[];
  let mode='stale',complete;
  w.fetch=async(url,opts)=>{
    if(url===path)return {ok:true,json:async()=>structuredClone(run)};
    if(url===path+'/power/plan'){
      assert.equal(opts.headers['X-Proxmate-Server'],f.server.id);
      const {operation}=JSON.parse(opts.body);
      const machines=run.machines.map((m,i)=>({...m,status:i===0?'running':'stopped',
        action:i===1?'existing':mode==='idle'||((i===0)===(operation==='start'))?'unchanged':operation}));
      if(operation==='shutdown')machines.reverse();
      const plan={id:mode==='idle'?null:'power-1',run_id:mode==='mismatch'?'other':run.id,
        server_id:f.server.id,name:run.name,operation,machines};
      if(mode==='stale')return new Promise(resolve=>{complete=()=>resolve({ok:true,json:async()=>plan})});
      return {ok:true,json:async()=>plan};
    }
    if(url===path+'/power/run'){
      submissions.push(JSON.parse(opts.body));
      return {ok:true,json:async()=>({id:'power-1',url:'/api/jobs/power-1'})};
    }
    if(url==='/api/jobs/power-1')return {ok:true,json:async()=>({id:'power-1',action:'lab-power',operation:'shutdown',
      target:{name:run.name},status:'queued',log:'Queued lab power changes'})};
    return fetch(url,opts);
  };
  try{
    const click=async selector=>{doc.querySelector(selector).click();await f.settle()};
    const next=()=>click('#lab-next');
    await w.eval("openLabRun('sample')");
    await click('[data-power=start]');await next();
    complete();await f.settle();
    assert.ok(doc.querySelector('#lab-run'));
    mode='mismatch';
    await click('[data-power=start]');
    assert.match(doc.querySelector('#lab-error').textContent,/deployment or server changed/);
    await next();
    mode='idle';await click('[data-power=start]');
    assert.match(doc.querySelector('#lab-fields').textContent,/No changes needed/);
    assert.equal(doc.querySelector('#lab-fields input'),null);
    await next();
    mode='normal';
    await click('[data-power=start]');
    assert.equal(doc.querySelector('#lab-next').textContent,'Start 1 VM');
    assert.match(doc.querySelector('.lab-power-review').textContent,/Existing VM · untouched/);
    await click('[data-power-back]');
    await click('[data-power=shutdown]');
    assert.equal(doc.querySelector('#lab-next').textContent,'Shut down 1 VM');
    assert.deepEqual([...doc.querySelectorAll('.lab-power-review li strong')].map(s=>s.textContent),['web','tools','db']);
    await next();
    assert.match(doc.querySelector('#lab-error').textContent,/Confirm the listed power/);
    assert.deepEqual(submissions,[]);
    await click('#lab-fields input[name=confirmed]');await next();
    assert.deepEqual(submissions,[{plan_id:'power-1',confirmed:true}]);
    assert.equal(doc.querySelector('#lab-dialog').open,false);
    assert.equal(doc.querySelector('#job-log').dataset.job,'power-1');
    assert.equal(w.location.hash,'#jobs');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('deployment checks are explicit, bound to the selected run and invalidate stale console links',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const run={name:'Small lab',id:'sample',created:1,status:'succeeded',server_id:f.server.id,
    machines:['web','tools','client'].map((key,i)=>({key,name:key,node:'pve',vmid:201+i,after:[],status:'succeeded',
      mode:i===1?'existing':'create',owned:i!==1,job_id:'job-'+i}))};
  const path='/api/simple/labs/runs/sample',consoleUrl=path+'/console?job_id=job-1';
  const preview={id:run.id,server_id:f.server.id,checked_at:2,machines:[
    {key:'web',identity:'matched',power:'stopped',verified_at:1,credential_use:'shared',cleanup:'review'},
    {key:'tools',identity:'matched',power:'running',cleanup:'existing',current_name:'old-<tools>',console_url:consoleUrl},
    {key:'client',identity:'changed',cleanup:'unverified'}]};
  let probes=0,pending;
  w.fetch=async(url,opts)=>{
    if(url==='/api/activity')return activityResponse([{...run.machines[0],id:'job-0',action:'simple',created:1,server_id:f.server.id,lab_run_id:'sample'}]);
    if(url===path)return {ok:true,json:async()=>structuredClone(run)};
    if(url===path+'/inspect'){
      assert.equal(opts.method,'POST');assert.equal(opts.headers['X-Proxmate-Server'],f.server.id);
      assert.deepEqual(JSON.parse(opts.body),{});
      probes++;
      if(probes===1)return {ok:false,status:502,json:async()=>({error:'Host unavailable'})};
      if(probes===3)return new Promise(resolve=>{pending=()=>resolve({ok:true,json:async()=>preview})});
      return {ok:true,json:async()=>preview};
    }
    return fetch(url,opts);
  };
  try{
    await w.eval('refresh()');
    doc.querySelector('nav [data-view=jobs]').click();
    doc.querySelector('[data-activity-lab]').click();await f.settle();
    assert.equal(probes,0);
    const check=()=>doc.querySelector('#lab-check-machines').click();
    check();await f.settle();assert.match(doc.querySelector('#lab-run').textContent,/Host unavailable/);
    check();await f.settle();
    const panel=doc.querySelector('#lab-run');
    assert.match(panel.textContent,/Shared login/);
    assert.match(panel.textContent,/Last verified/);
    assert.match(panel.textContent,/Identity changed/);
    assert.match(panel.textContent,/1 for manual review/);
    assert.match(panel.textContent,/Keep existing VM/);
    assert.match(panel.textContent,/Current name · old-<tools>/);
    assert.equal(panel.querySelector('tools'),null);
    assert.equal(panel.querySelector('a[href^="/api/"]').getAttribute('href'),consoleUrl);
    assert.match(panel.querySelector('a[href^="/static/console.html"]').hash,/run_id=sample&job_id=job-1/);
    assert.equal(panel.querySelectorAll('a').length,2);
    assert.doesNotMatch(panel.textContent,/Host unavailable/);
    run.machines[1].status='failed';run.status='failed';
    doc.querySelector('#lab-next').click();await f.settle();
    assert.equal(panel.querySelector('a'),null);
    check();await f.settle();
    doc.querySelector('#lab-close').click();
    await w.eval("openLabRun('sample')");
    pending();await f.settle();
    assert.equal(doc.querySelector('#lab-run a'),null);
    assert.equal(probes,3);assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('reopening a saved lab handles optional manifest fields, stale dialogs and names on the destination',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  const machines=[{key:'longmachinex-01',os:'ubuntu',source:{kind:'cloud'},secret_inputs:[]},
    {key:'constructor',os:'ubuntu',source:{kind:'cloud'},secret_inputs:[]}];
  const pack={id:'portable',name:'Saved pack',machines,scripts:{}};
  let resolveInspection;
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/labs/packs')return {ok:true,json:async()=>[{id:'portable',name:'Saved pack',machine_count:2,created:123}]};
    if(url==='/api/simple/labs/packs/portable')return {ok:true,json:()=>new Promise(resolve=>{resolveInspection=resolve})};
    return original(url,opts);
  };
  try{
    w.eval("jobs=[{status:'waiting',target:{name:'longmachi-01'}}]");
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    const shelf=doc.querySelector('#lab-packs');
    assert.match(shelf.textContent,/Saved pack.*2 machines/);
    assert.equal(shelf.querySelector('a').getAttribute('href'),'/api/simple/labs/packs/portable/export');
    shelf.querySelector('[data-pack-action=setup]').click();await f.settle();
    doc.querySelector('#lab-close').click();doc.querySelector('#lab-import').click();
    resolveInspection(pack);await f.settle();
    assert.equal(doc.querySelector('#lab-title').textContent,'Import lab pack');
    assert.equal(doc.querySelector('#lab-fields a[download]').getAttribute('href'),'/api/simple/labs/example');
    doc.querySelector('#lab-close').click();
    shelf.querySelector('[data-pack-action=setup]').click();await f.settle();
    doc.querySelector('#lab-dialog').dispatchEvent(new w.Event('close'));
    resolveInspection(pack);await f.settle();
    const names=[...doc.querySelectorAll('#lab-fields [name=name]')].map(n=>n.value);
    assert.deepEqual(names,['longmachin-2','constructor']);
    assert.equal(doc.querySelector('#lab-fields [name=linux_password]').value,'');
    assert.match(doc.querySelector('#lab-fields').textContent,/Ready to start independently/);
    assert.equal(f.calls.some(([url])=>url==='/api/simple/labs/plan'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Create lab combines new builds, copied settings and existing guest roles with ordered editable scripts',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,orig=w.fetch,calls=[];
  f.records.tasks.push({id:'dc',name:'Set up domain',platform:'windows',parameters:{domain:'Domain',restore:'Restore password'},
    input_types:{domain:{type:'dns_domain'},restore:{type:'password'}}});
  w.fetch=async(url,opts={})=>{
    if(url==='/api/simple/labs/machine-source'){
      calls.push([url,JSON.parse(opts.body)]);
      return {ok:true,json:async()=>({basis:'guided',name:'Original',base_job_id:'old-job',os:'windows',source:{kind:'iso',hint:'Windows Server 2025.iso'},
        settings:{cores:8,memory:8192,locale:'en-GB'},tasks:[{name:'Frozen script',parameters:{tag:'Tag'},params:{tag:'Old'}}]})};
    }
    if(opts.method==='POST'&&url==='/api/simple/labs/packs'){
      calls.push([url,JSON.parse(opts.body)]);
      return {ok:true,json:async()=>({id:'saved',name:'Pair and role'})};
    }
    return orig(url,opts);
  };
  const change=(el,value)=>{el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}))};
  const addTask=(row,id)=>{
    row.querySelector('[data-role-pane=process]').click();
    row.querySelector('[data-add-catalog="'+id+'"]').click();
  };
  const addRole=async(mode,source)=>{
    doc.querySelector('#design-add-role').click();
    doc.querySelector('[name=role_method][value='+mode+']').click();
    if(source)change(doc.querySelector('#design-add-panel [name=existing_vm]'),source);
    doc.querySelector('#design-accept-role').click();await f.settle();
  };
  try{
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    doc.querySelector('#lab-create').click();await f.settle();
    doc.querySelector('[name=lab_name]').value='Pair and role';
    await addRole('new');
    const first=doc.querySelector('.design-machine');
    first.querySelector('[name=key]').value='tools';
    first.querySelector('[name=cores]').value='4';
    addTask(first,'linux-package');first.querySelector('[data-task-input=package]').value='curl';
    await addRole('copy','0');
    const second=doc.querySelectorAll('.design-machine')[1];
    assert.equal(second.querySelector('[name=cores]').value,'8');
    assert.equal(second.querySelector('[name=memory_gb]').value,'8');
    assert.equal(second.querySelector('[name=media_hint]').value,'name:Windows Server 2025.iso');
    [...second.querySelectorAll('button')].find(b=>b.textContent==='Read editions from ISO').click();await f.settle();
    change(second.querySelector('[name=edition_label]'),'Standard (Desktop Experience)');
    second.querySelector('[data-task-input=tag]').value='New';
    addTask(second,'dc');second.querySelector('[data-task-input=domain]').value='lab.example.test';
    second.querySelector('[data-task-action=up][data-index="1"]').click();
    second.querySelector('[data-dependency]').click();
    await addRole('existing','0');
    const third=doc.querySelectorAll('.design-machine')[2];
    assert.equal(third.querySelector('[name=os]').value,'windows');
    assert.equal(third.querySelector('[name=memory_gb]'),null);assert.equal(third.querySelector('[data-script-step]'),null);
    addTask(third,'install-chocolatey');
    assert.equal(doc.querySelector('#lab-fields input[type=password]'),null);
    assert.match(second.textContent,/deployment/i);
    assert.equal(first.hidden,true);assert.equal(third.hidden,false);
    doc.querySelector('#lab-next').click();await f.settle();
    const draft=calls.find(([path])=>path.endsWith('/packs'))[1];
    assert.deepEqual(draft,{name:'Pair and role',machines:[
      {key:'tools',os:'ubuntu',source:{kind:'cloud'},settings:{cores:4},after:[],tasks:[{id:'linux-package',params:{package:'curl'}}]},
      {key:'Original',os:'windows',source:{kind:'iso',hint:'Windows Server 2025.iso',edition:'Standard (Desktop Experience)'},settings:{cores:8,memory:8192,locale:'en-GB'},
        base_job_id:'old-job',after:['tools'],tasks:[{id:'dc',params:{domain:'lab.example.test'}},{original:0,params:{tag:'New'}}]},
      {key:'Original-2',os:'windows',source:{kind:'existing',hint:'Original'},after:[],tasks:[{id:'install-chocolatey',params:{}}]}]});
    assert.equal(doc.querySelector('#lab-title').textContent,'Lab saved');
    assert.equal(f.calls.some(([url])=>/labs\/(run|plan)$/.test(url)),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('existing-only lab deliberately selects its target, uses the saved login and requires the existing-VM confirmation',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch,requests=[];
  f.records.connections.push({id:'pve:201',node:'pve',vmid:201,platform:'linux',credential_id:'saved'},
    {id:'pve:203',node:'pve',vmid:203,platform:'windows',credential_id:'windows',verified_at:1});
  const machine={key:'service',os:'linux',source:{kind:'existing',hint:'Test VM'},tasks:[{run:'linux-package',version:1,with:{package:'curl'}}],secret_inputs:[]};
  const pack={id:'s',name:'Configure',machines:[machine],scripts:{}};
  w.fetch=async(url,opts={})=>{
    if(url==='/api/simple/resources')return {ok:true,json:async()=>[
      {type:'qemu',name:'Test VM',node:'pve',vmid:201,status:'running'},
      {type:'qemu',name:'Offline',node:'pve',vmid:202,status:'stopped'},
      {type:'qemu',name:'Windows',node:'pve',vmid:203,status:'running'},
      {type:'qemu',name:'Unknown',node:'pve',vmid:204,status:'running'}]};
    if(!url.startsWith('/api/simple/labs/'))return original(url,opts);
    const body=opts.body?JSON.parse(opts.body):null;
    requests.push([url,body]);let value=[];
    if(url.endsWith('/packs'))value=[{id:'s',name:'Configure',created:1,machine_count:1}];
    if(url.endsWith('/packs/s'))value=pack;
    if(url.endsWith('/plan'))value={id:'review',name:'Configure',dangerous:true,existing:true,machines:[{key:'service',after:[],mode:'existing',
      plan:{targets:[{name:'Test VM',node:'pve',vmid:201,guest_host:'192.0.2.31',platform:'linux',credential_name:'Server login'}],tasks:[],snapshot_before:false}}]};
    if(url.endsWith('/run'))value={id:'run',name:'Configure',status:'queued',machines:[{...machine,mode:'existing',name:'Test VM',node:'pve',vmid:201,after:[],job_id:'child',status:'queued'}]};
    return {ok:true,json:async()=>value};
  };
  try{
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    doc.querySelector('#lab-packs [data-pack-action=setup]').click();await f.settle();
    assert.equal(f.calls.some(([url])=>url==='/api/simple/options'),false);
    const target=doc.querySelector('#lab-fields [name=target]');
    assert.equal(target.value,'');assert.equal(target.querySelector('[value="pve:202"]').disabled,true);
    assert.equal(target.querySelector('[value="pve:203"]').disabled,true);
    assert.equal(target.querySelector('[value="pve:204"]').disabled,false);
    target.value='pve:204';target.dispatchEvent(new w.Event('change'));
    doc.querySelector('.lab-new-login [name=username]').value='operator';
    doc.querySelector('.lab-new-login [name=password]').value='TemporaryGuest#123';
    target.value='pve:201';target.dispatchEvent(new w.Event('change'));
    assert.match(doc.querySelector('.lab-target-login').textContent,/saved Linux login/);
    assert.equal(doc.querySelector('#lab-fields [name=password]'),null);
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(requests.find(([url])=>url.endsWith('/plan'))[1],{pack_id:'s',bindings:{service:{node:'pve',vmid:201}},secrets:{service:{}}});
    assert.match(doc.querySelector('#lab-fields legend').textContent,/Run scripts on existing VM · Test VM/);
    doc.querySelector('#lab-fields [name=confirmed]').click();doc.querySelector('#lab-fields [name=risk_confirmed]').click();
    doc.querySelector('#lab-next').click();await f.settle();
    assert.equal(requests.some(([url])=>url.endsWith('/run')),false);
    doc.querySelector('#lab-fields [name=existing_confirmed]').click();
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(requests.find(([url])=>url.endsWith('/run'))[1],{plan_id:'review',confirmed:true,risk_confirmed:true,existing_confirmed:true});
    assert.match(doc.querySelector('#lab-run').textContent,/Scripts on existing VM/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Labs lists support retries and filters, and saved packs retain frozen steps when edited as copies',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,original=w.fetch;
  let attempts=0,created;
  const machine={key:'files',os:'ubuntu',source:{kind:'cloud'},settings:{cores:4},tasks:[{file:'tasks/tools.yml'}],
    editable_tasks:[{name:'Frozen tools',parameters:{folder:'Folder'},defaults:{folder:'Tools'},params:{folder:'Demo'}}],secret_inputs:[]};
  const saved={id:'original',name:'Lab A',machines:[machine],scripts:{'tasks/tools.yml':'- name: Prepare tools'}};
  w.fetch=async(url,opts={})=>{
    const json=value=>({ok:true,json:async()=>value});
    if(url==='/api/simple/labs/packs'&&opts.method==='POST'){created=JSON.parse(opts.body);return json({id:'copy',name:created.name})}
    if(url==='/api/simple/labs/packs'){
      if(++attempts===1)return {ok:false,status:503,json:async()=>({error:'Temporarily unavailable'})};
      return json([{id:'original',name:'Lab A',machine_count:1,created:1}]);
    }
    if(url==='/api/simple/labs/runs')return json([]);
    if(url==='/api/simple/labs/packs/original')return json(saved);
    if(url==='/api/simple/recipes')return json([{id:'recipe',name:'Windows seed'}]);
    if(url==='/api/simple/recipes/recipe/lab-source')return json({base_recipe_id:'recipe',os:'windows',source:{kind:'iso'},settings:{},
      tasks:[{name:'Frozen setup',parameters:{},params:{}}]});
    return original(url,opts);
  };
  try{
    doc.querySelector('nav [data-view=labs]').click();await f.settle();
    assert.match(doc.querySelector('#lab-packs').textContent,/Could not load/);
    doc.querySelector('#lab-packs button').click();await f.settle();
    const search=doc.querySelector('.lab-library input[type=search]');
    search.value='absent';search.dispatchEvent(new w.Event('input'));
    assert.match(doc.querySelector('#lab-packs').textContent,/No matches/);
    assert.ok(doc.querySelector('#lab-packs .bi-search'));
    assert.equal(doc.querySelector('#lab-packs svg'),null);
    doc.querySelector('#lab-packs button').click();
    doc.querySelector('[data-lab-list=runs]').click();await f.settle();assert.match(doc.querySelector('#lab-runs').textContent,/No deployments yet/);
    doc.querySelector('[data-lab-list=packs]').click();await f.settle();
    doc.querySelector('#lab-packs [data-pack-action=edit]').click();await f.settle();
    assert.equal(doc.querySelector('#lab-next').textContent,'Save copy');
    assert.equal(doc.querySelector('[name=lab_name]').value,'Lab A (copy)');
    const first=doc.querySelector('.design-machine');
    assert.match(first.querySelector('.design-process').textContent,/Frozen tools/);
    first.querySelector('[data-task-input=folder]').value=''; // Save should navigate back to this role to report the missing setting.
    doc.querySelector('#design-add-role').click();doc.querySelector('[name=role_method][value=saved]').click();
    doc.querySelector('[name=saved_build]').value='recipe';doc.querySelector('#design-accept-role').click();await f.settle();
    const second=doc.querySelectorAll('.design-machine')[1];
    assert.equal(first.hidden,true);assert.equal(second.hidden,false);
    second.querySelector('[data-role-pane=settings]').click();second.querySelector('[data-dependency]').click();
    doc.querySelector('#lab-next').click();await f.settle();
    assert.equal(created,undefined);assert.equal(first.hidden,false);assert.equal(first.querySelector('.design-process').hidden,false);
    first.querySelector('[data-task-input=folder]').value='Fresh';
    const filter=first.querySelector('[data-script-search]');
    filter.value='Linux package';filter.dispatchEvent(new w.Event('input'));
    assert.ok(first.querySelector('[data-add-catalog=linux-package]'));assert.equal(first.querySelector('[data-add-catalog=install-chocolatey]'),null);
    doc.querySelector('#lab-next').click();await f.settle();
    assert.deepEqual(created,{name:'Lab A (copy)',machines:[
      {key:'files',os:'ubuntu',source:{kind:'cloud'},settings:{cores:4},after:[],base_pack_id:'original',base_role:'files',tasks:[{original:0,params:{folder:'Fresh'}}]},
      {key:'Windows-seed',os:'windows',source:{kind:'iso'},settings:{},after:['files'],base_recipe_id:'recipe',tasks:[{original:0,params:{}}]}]});
    assert.equal(f.calls.some(([url])=>url==='/api/simple/labs/run'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Create machine filters large template and saved build lists independently',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const templates=Array.from({length:8},(_,i)=>({type:'qemu',node:'pve',vmid:701+i,
    name:'windows-'+i,template:1,tags:i===4?'development':'prod'}));
  const builds=templates.map((m,i)=>({os:'windows',name:'Build '+i,id:String(i),edition:'Standard'}));
  w.fetch=(url,opts)=>url==='/api/simple/recipes'?Promise.resolve({ok:true,json:async()=>builds}):fetch(url,opts);
  try{
    w.eval('state.resources.push(...'+JSON.stringify(templates)+')');
    doc.querySelector('nav [data-view=create]').click();await f.settle();
    const matches=(area,query)=>{
      const list=doc.querySelector(area),field=list.querySelector('input[type=search]');
      field.value=query;field.dispatchEvent(new w.Event('input',{bubbles:true}));
      return [...list.querySelectorAll('.saved-build:not([hidden])')];
    };
    assert.equal(matches('.template-shelf','dev 705')[0].querySelector('button').dataset.cloneTemplate,'705');
    assert.match(matches('#saved-builds','standard 5')[0].textContent,/Build 5/);
    assert.equal(matches('#saved-builds','unknown').length,0);
    assert.equal(doc.querySelector('#saved-builds [role=status]').hidden,false);
    assert.equal(doc.querySelectorAll('.template-shelf .saved-build:not([hidden])').length,1);
    assert.equal(matches('.template-shelf','').length,templates.length);
    assert.equal(matches('#saved-builds','').length,builds.length);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Guest updates lists saved results, pins the chosen VMs, and checks without installing',async()=>{
  const f=await fixture(),{w}=f,doc=w.document,fetch=w.fetch,calls=[];
  const one={node:'pve',vmid:201,identity:'a'},two={node:'pve',vmid:202,identity:'b'};
  const machines=[{...one,ready:true,name:'box01',platform:'windows',status:'running',
    last:{job_id:'j',mode:'check',status:'succeeded',available:13,reboot_required:true,checked_at:123}},
    {...two,name:'box02',ready:true,status:'running',platform:'linux'},
    {node:'pve',vmid:203,name:'other',ready:false,reason:'Verify guest login'}];
  const ok=data=>({ok:true,json:async()=>data});
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/updates')return ok({server_id:f.server.id,limit:20,machines});
    if(url.startsWith('/api/simple/updates/')){
      const data=JSON.parse(opts.body);
      calls.push(data);
      return ok({...data,server_id:f.server.id,id:'check',reboot:false,snapshot_before:false,scope:{}});
    }
    return fetch(url,opts);
  };
  try{
    doc.querySelector('nav [data-view=updates]').click();await f.settle();
    assert.equal(calls.length,0);
    assert.match(doc.querySelector('#update-list').textContent,/13 pendingRestart needed/);
    assert.equal(doc.querySelectorAll('[data-update-key]:enabled').length,2);
    doc.querySelector('[data-update-reload]').click();await f.settle();
    assert.equal(calls.length,0);
    const filter=doc.querySelector('.update-filters select');
    filter.value='reboot';filter.onchange();
    assert.equal(doc.querySelectorAll('.update-row').length,1);
    doc.querySelector('#update-all').click();
    filter.value='';filter.onchange();
    assert.equal(doc.querySelectorAll('[data-update-key]:checked').length,1);
    doc.querySelector('[data-update-action=check]').click();await f.settle();
    assert.deepEqual(calls,[{mode:'check',targets:[one]}]);
    assert.equal(doc.querySelector('.update-options'),null);
    doc.querySelector('#manage-submit').click();await f.settle();
    assert.deepEqual(calls[1],{plan_id:'check',confirmed:true});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Guest updates never submits an older review after changing snapshot and reboot choices',async()=>{
  const f=await fixture(),{w}=f,doc=w.document,fetch=w.fetch,requests=[],sent=[];
  const machine={node:'pve',vmid:201,identity:'selected',name:'web',ready:true,platform:'linux'};
  const ok=data=>({ok:true,json:async()=>data});
  w.fetch=async(url,opts)=>{
    if(url==='/api/simple/updates')return ok({server_id:f.server.id,limit:20,machines:[machine]});
    if(url==='/api/simple/updates/plan')return new Promise(resolve=>{
      const data=JSON.parse(opts.body);
      requests.push({data,finish:id=>resolve(ok({...data,id,server_id:f.server.id,scope:{linux:'Packages'},
        targets:[{...machine,credential_name:'Guest login'}]}))});
    });
    if(url==='/api/simple/updates/run'){sent.push(JSON.parse(opts.body));return ok({id:'job'})}
    return fetch(url,opts);
  };
  try{
    w.eval('openGuestUpdates('+JSON.stringify(machine)+')');await f.settle();
    doc.querySelector('[data-update-action=install]').click();await f.settle();
    const submit=doc.querySelector('#manage-submit');
    assert.ok(submit.disabled);
    assert.equal(requests[0].data.snapshot_before,true);
    assert.equal(requests[0].data.reboot,false);
    doc.querySelector('.update-options input[name=snapshot_before]').click();
    doc.querySelector('.update-options input[name=reboot]').click();await f.settle();
    assert.ok(submit.disabled);
    assert.equal(requests.length,3);
    requests[2].finish('current');await f.settle();
    requests[0].finish('old');requests[1].finish('older');await f.settle();
    assert.match(doc.querySelector('#update-review').textContent,/No pre-update snapshots/);
    assert.ok(!submit.disabled);
    submit.click();await f.settle();
    assert.deepEqual(sent,[{plan_id:'current',confirmed:true,reboot_confirmed:true}]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('primary headings and empty lab views use local decorative illustrations',async()=>{
  const art=new JSDOM(fs.readFileSync('static/workspace-art.svg','utf8'),{contentType:'image/svg+xml'});
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  w.fetch=(url,opts)=>['/api/simple/labs/packs','/api/simple/labs/runs'].includes(url)
    ? Promise.resolve({ok:true,json:async()=>[]}) : fetch(url,opts);
  function checkArt(container,id){
    const icon=doc.querySelector(container+' svg[aria-hidden=true]');
    assert.ok(icon,id);
    assert.equal(icon.querySelector('use').getAttribute('href'),'/static/workspace-art.svg#'+id);
    assert.ok(art.window.document.querySelector('symbol#'+id),id);
  }
  try{
    for(const link of doc.querySelectorAll('#workspace-nav .nav-section [data-view]')){
      link.click();await f.settle();
      checkArt('.page-heading',link.dataset.view);
      if(link.dataset.view==='labs'){
        checkArt('#lab-packs','empty-packs');
        doc.querySelector('[data-lab-list=runs]').click();await f.settle();
        checkArt('#lab-runs','empty-runs');
      }
    }
    doc.querySelector('.advanced-nav [data-view=overview]').click();await f.settle();
    assert.ok(doc.querySelector('.page-heading .bi-speedometer2[aria-hidden=true]'));
    assert.deepEqual(f.errors,[]);
  }finally{art.window.close();f.close()}
});

test('Network map and Health filter reported results, link to the correct tab and ignore stale reads',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const map={server_id:f.server.id,checked_at:100,nodes:['pve'],warnings:[],
    bridges:[{node:'pve',bridge:'vmbr0',addresses:['192.0.2.2'],active:true,vlan_aware:true}],
    machines:['dc01','member01','off'].map((name,i)=>({node:'pve',name,vmid:201+i,status:i===2?'stopped':'running',
      networks:[{bridge:'vmbr0',vlan:i===2?'3':'24',mac:'AA:AA:AA:AA:AA:0'+i,connected:true,slot:'net0',
        addresses:i===2?[]:['192.0.2.110'],conflicts:i===2?[]:[0]}],tags:['lab'],other_addresses:[],agent:'responding'})),
    conflicts:[{kind:'ip',value:'192.0.2.110',node:'pve',bridge:'vmbr0',vlan:'24',peers:[{name:'<guest>',vmid:201},{name:'member01',vmid:202}]}]};
  const checks=[],el=selector=>doc.querySelector(selector),all=selector=>doc.querySelectorAll(selector);
  const coverage={server_id:f.server.id,checked_at:100,nodes:[{node:'pve',status:'partial',stores:[{storage:'vault',status:'offline'}]}],
    machines:[{vmid:201,node:'pve',name:'Test VM',status:'unknown',count:0,latest:null}]};
  const health={...map,storage:[],coverage,backups:{found:1,missing:1,unknown:1},counts:{urgent:1,review:1,unknown:1,info:0},findings:[
    {category:'backups',level:'unknown',title:'Incomplete backup visibility',detail:'vault (offline)',view:'machines'},
    {category:'network',level:'urgent',title:'IP conflict',detail:'<img onerror=bad()>',view:'topology'},
    {category:'backups',level:'review',title:'No backup found',detail:'Check storage',node:'pve',vmid:201,name:'dc01',tab:'backups'}]};
  let resolve;
  w.fetch=async(url,opts)=>{
    if(!['/api/simple/topology','/api/simple/maintenance'].includes(url))return fetch(url,opts);
    assert.equal(opts.headers['X-Proxmate-Server'],f.server.id);assert.deepEqual(JSON.parse(opts.body),{});
    checks.push(url);
    if(checks.length===1)return new Promise(done=>{resolve=()=>done({ok:true,json:async()=>map})});
    return {ok:true,json:async()=>url.endsWith('/topology')?map:health};
  };
  try{
    const navigate=async name=>{el('nav [data-view="'+name+'"]').click();await f.settle()};
    await navigate('topology');await navigate('health');
    resolve();await f.settle();
    assert.equal(el('h1').textContent,'Health');
    assert.equal(el('.health-item img'),null);
    el('[data-level=review]').click();assert.equal(all('.health-item').length,1);
    assert.equal(el('.health-item a').getAttribute('href'),'#machine/'+f.server.id+'/pve/201/backups');
    el('[data-report-clear]').click();assert.equal(all('.health-item').length,3);
    el('[data-coverage=unknown]').click();await f.settle();
    assert.equal(el('#backup-filter').value,'unknown');
    assert.match(el('#inventory-backups').textContent,/vault \(offline\)/);
    assert.match(el('#machine-rows').textContent,/Backup unknown/);
    assert.equal(f.calls.some(([url])=>url.includes('backup-coverage')),false);
    await navigate('topology');assert.equal(all('.net-guest').length,3);
    assert.equal(el('.net-alerts guest'),null);assert.match(el('.net-alerts').textContent,/<guest>/);
    el('[data-focus-conflicts]').click();assert.equal(all('.net-guest').length,2);
    el('[data-report-clear]').click();
    const query=el('[data-filter=search]');
    query.value='off';query.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(all('.net-guest').length,1);
    const result=el('.net-guest');query.dispatchEvent(new w.Event('change',{bubbles:true}));
    assert.ok(result.isConnected);
    assert.equal(result.getAttribute('href'),'#machine/'+f.server.id+'/pve/203/network');
    w.eval('render()');await f.settle();
    assert.equal(checks.length,3);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('workspace navigation has named destinations and preserves routes through browser history',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  try{
    const navigate=name=>doc.querySelector('nav [data-view="'+name+'"]').click();
    navigate('create');await f.settle();
    assert.equal(w.location.hash,'#create');
    assert.equal(doc.querySelector('nav [aria-current=page]').textContent,'Create machine');
    doc.querySelector('[data-build-purpose=template]').click();
    assert.equal(doc.querySelectorAll('.platform-card[data-purpose=template]').length,4);
    navigate('labs');await f.settle();assert.equal(doc.querySelector('#workspace-location').textContent,'Labs');
    w.history.back();await new Promise(resolve=>w.addEventListener('hashchange',resolve,{once:true}));
    assert.equal(doc.querySelector('h1').textContent,'Create machine');
    navigate('machines');
    w.eval("state.resources.push({type:'qemu',template:1,node:'pve',vmid:998,name:'golden-base'})");
    doc.querySelector('[data-machine-status=templates]').click();
    assert.equal(doc.querySelector('.operation-controls').hidden,true);
    assert.ok(doc.querySelector('[data-clone-template="998"]'));
    navigate('jobs');doc.querySelector('[data-activity-filter=active]').click();
    assert.equal(doc.querySelector('[data-activity-filter=active]').getAttribute('aria-pressed'),'true');
    assert.equal(f.calls.some(([url])=>url==='/api/state'),false);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('a checked installer is handed to the wizard on its exact node with its chosen guest tools',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document;
  const fetch=w.fetch,source='pool:iso/unlabelled.iso',agent='pool:iso/virtio-test.iso';
  w.fetch=async(url,opts)=>{
    const result=await fetch(url,opts);
    if(url==='/api/simple/options'){
      const options=await result.json();
      options.destinations.push({...options.destinations[0],node:'second',agent_iso:'pool:iso/virtio-old.iso',
        isos:[{id:source,label:'unlabelled.iso',windows_label:null},{id:'pool:iso/win2025.iso',label:'win2025.iso',windows_label:'Windows Server 2025'}],driver_isos:[agent]});
    }
    return result;
  };
  try{
    await w.eval('openSimpleMedia("windows","second",'+JSON.stringify(source)+','+JSON.stringify(agent)+')');
    const form=doc.querySelector('#simple-form');
    assert.equal(form.elements.node.value,'second');
    assert.equal(form.elements.source.value,source);
    assert.equal(form.elements.agent_iso.value,agent);
    doc.querySelector('#simple-close').click();
    await w.eval('openSimpleMedia("windows","second","missing.iso")');
    assert.equal(doc.querySelector('#simple-dialog').open,false);
    assert.match(doc.querySelector('#notice').textContent,/no longer available/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab designer preserves predecessor links, shared defaults, service checks and original steps on a copy',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const edit=(input,value)=>{input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}))};
  const shared={shared:'company',default:'Hilltop'};
  const task={name:'Write service settings',parameters:{company:'Display name',host:'Server',addr:'Address'},
    input_types:{company:{type:'company'}},params:{company:shared,host:{from:'db',field:'hostname'},addr:{from:'db',field:'ipv4'}},lab_linkable:true};
  const pack={name:'Connect',id:'test',machines:[
    {key:'db',os:'ubuntu',source:{kind:'cloud'},after:[],tasks:[{}],checks:['service:database','web'],
      editable_tasks:[{name:'Start',parameters:{company:'Display name'},input_types:task.input_types,params:{company:shared}}]},
    {key:'web',os:'ubuntu',source:{kind:'cloud'},after:['db'],tasks:[{}],editable_tasks:[task]}
  ]};
  let saved;
  w.fetch=async(url,opts)=>{
    if(url.endsWith('/labs/packs/test'))return {ok:true,json:async()=>pack};
    if(url.endsWith('/labs/packs')&&opts.method==='POST'){
      saved=JSON.parse(opts.body);return {ok:true,json:async()=>({name:saved.name,id:'copy'})};
    }
    return fetch(url,opts);
  };
  try{
    await w.openLabDesigner('test');
    const first=$('.design-machine'),second=$('.design-machine:nth-child(2)');
    assert.doesNotMatch($('#lab-fields').textContent,/object Object/);
    assert.equal(first.querySelector('.lab-check-options input[value=login]').disabled,true);
    edit(first.querySelector('[data-task-input=company]'),'Day & Night');
    assert.equal(second.querySelector('[data-task-input=company]').value,'Day & Night');
    edit(first.querySelector('[name=key]'),'store');
    await click('[data-choose-role="2"]');
    const addr=second.querySelector('[data-task-input=addr]');
    assert.equal(addr.disabled,true);
    const mode=addr.closest('.lab-input').querySelector('[data-lab-mode]');
    assert.equal(mode.value,'ipv4:store');
    second.querySelector('[data-dependency]').click();
    assert.equal(mode.validity.valid,false);
    await click('#lab-next');
    assert.equal(saved,undefined);
    second.querySelector('[data-dependency]').click();
    assert.equal(mode.validity.valid,true);
    await click('#lab-next');
    assert.deepEqual(saved.machines[0].checks,['service:database','web']);
    assert.deepEqual(saved.machines[1].after,['store']);
    assert.deepEqual(saved.machines[1].tasks,[{original:0,params:{company:{shared:'company',default:'Day & Night'},
      host:{from:'store',field:'hostname'},addr:{from:'store',field:'ipv4'}}}]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('one fresh join password applies only to opted-in members of the same new domain',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const domain={shared:'domain',default:'practice.test'};
  const machine=(key,user,domain_name=domain)=>({key,os:'windows',source:{kind:'iso'},after:user?['dc01']:[],
    dns_sources:user?['dc01']:[],secret_inputs:[{key:key+'_secret'}],
    tasks:[{run:user?'windows-domain-member':'windows-domain-controller',version:1,with:{domain_name,
      ...(user?{join_user:user,join_password:{prompt:key+'_secret'}}:{dsrm_password:{prompt:key+'_secret'}})}}]});
  const pack={id:'office',name:'Office',values:{domain:domain.default,another:domain.default},scripts:{},machines:[
    machine('dc01'),machine('files','LabJoin'),machine('web','LabJoin'),machine('desk','LabJoin'),
    machine('other','OtherUser'),machine('training','LabJoin',{...domain,shared:'another'})
  ]};
  const posts=[];
  w.fetch=async(url,opts={})=>{
    if(url.endsWith('/labs/packs/office'))return {ok:true,json:async()=>pack};
    if(url.endsWith('/labs/plan')){
      posts.push(JSON.parse(opts.body));
      return {ok:false,status:409,json:async()=>({error:'End of test'})};
    }
    return fetch(url,opts);
  };
  try{
    await w.openSavedPack('office');await f.settle();
    assert.equal(doc.querySelectorAll('[data-share-join]').length,1);
    assert.equal($('[data-share-join]').checked,false);
    assert.match($('.lab-join-group').textContent,/files, web, desk/);
    assert.doesNotMatch($('.lab-join-group').textContent,/other|training/);
    const prompt=key=>$('[data-prompt="'+key+'_secret"]');
    const shared=()=> $('[data-join-password]');
    await click('[data-share-join]');
    assert.ok(!shared().disabled && shared().required);
    for(const key of ['files','web','desk'])assert.ok(prompt(key).disabled);
    for(const key of ['dc01','other','training'])assert.ok(!prompt(key).disabled);
    shared().value='NeverCarryOver!1';
    const dns=$('[data-machine-index="2"] [name=dns_from]');
    const change=()=>dns.dispatchEvent(new w.Event('change',{bubbles:true}));
    dns.value='';change();
    assert.equal(shared().value,'');assert.ok(shared().disabled);
    assert.equal(prompt('files').disabled,false);assert.equal($('.lab-join-group').hidden,true);
    dns.value='dc01';change();
    assert.equal($('[data-share-join]').checked,false);
    const name=$('[data-machine-index="2"] [name=name]');
    name.value='frontend';name.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.match($('.lab-join-group').textContent,/files, frontend, desk/);
    await click('[data-share-join]');
    for(const row of doc.querySelectorAll('[data-machine-index]')){
      row.querySelector('[name=password]').value='Guest-'+row.dataset.machineIndex+'!Example';
    }
    shared().value='UseForMembers!2';
    for(const key of ['dc01','other','training'])prompt(key).value=key+'-independent!';
    await click('#lab-next');
    assert.equal(posts.length,1);
    const sent=posts[0];
    assert.deepEqual(sent.values,pack.values);
    assert.doesNotMatch(JSON.stringify(sent.bindings),/UseForMembers/);
    for(const [i,m] of pack.machines.entries()){
      const value=sent.secrets[m.key];
      assert.equal(value.password,'Guest-'+i+'!Example');
      assert.deepEqual(value.inputs,{[m.key+'_secret']:i>=1 && i<=3?'UseForMembers!2':m.key+'-independent!'});
    }
    await click('[data-share-join]');
    assert.equal(shared().value,'');assert.equal(prompt('files').value,'');
    assert.equal(prompt('dc01').value,'dc01-independent!');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('shared lab setup asks once, preserves public choices on Back and requires separate baseline consent',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const pack={id:'site',name:'Website',values:{team:'North'},scripts:{},machines:[
    {key:'site',os:'ubuntu',after:[],source:{kind:'cloud'},secret_inputs:[],checks:['web'],
     tasks:[{run:'linux-package',with:{package:{shared:'team',default:'North'}},version:1}]}
  ]};
  const requests=[];
  w.fetch=async(url,opts)=>{
    if(url.endsWith('/labs/packs/site'))return {ok:true,json:async()=>pack};
    if(url.endsWith('/labs/plan')){
      const request=JSON.parse(opts.body);requests.push(request);
      return {ok:true,json:async()=>({name:pack.name,id:'plan',values:request.values,baseline:{snapshot:'clean-123'},
        machines:[{key:'site',mode:'create',after:[],plan:{os:'ubuntu',machines:[{name:'site',node:'pve',vmid:222,
          cores:1,memory:1024,disk:32,storage:'disks',bridge:'test'}],purpose:'vm',notes:[],checks:['login','web'],tasks:[]}}]})};
    }
    if(url.endsWith('/labs/run')){
      requests.push(JSON.parse(opts.body));
      return {ok:false,status:409,json:async()=>({error:'End of fixture'})};
    }
    return fetch(url,opts);
  };
  try{
    await w.openSavedPack('site');
    assert.equal(doc.querySelectorAll('[data-shared-input]').length,1);
    $('[data-shared-input]').value='South';
    await click('[name=baseline]');
    await click('#lab-next');
    assert.deepEqual(requests[0].values,{team:'South'});
    assert.equal(requests[0].baseline,true);
    assert.match($('#lab-fields').textContent,/Guest sign-in, Website/);
    await click('#lab-edit');
    assert.equal($('[data-shared-input]').value,'South');
    assert.ok($('[name=baseline]').checked);
    await click('#lab-next');await click('#lab-fields [name=confirmed]');await click('#lab-next');
    assert.match($('#lab-error').textContent,/reset point/);
    assert.equal(requests.length,2);
    await click('[name=baseline_confirmed]');await click('#lab-next');
    assert.deepEqual(requests[2],{plan_id:'plan',confirmed:true,baseline_confirmed:true,risk_confirmed:false});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('deployment keeps a failed check distinct from the build and validates recheck and reset targets',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const guest={key:'web',name:'web',node:'pve',vmid:201,mode:'create',owned:true,after:[],
    job_id:'machine',platform:'linux',status:'succeeded',checks:['login','web']};
  const report={id:'first',status:'failed',results:[{key:'web',check:'login',label:'Guest sign-in',status:'passed'},
    {key:'web',check:'web',label:'Website',status:'failed',hint:'Check localhost first.'}],checked_at:500,checkpoint_saved:false};
  const run={id:'example',name:'Training',server_id:f.server.id,status:'succeeded',machines:[guest],
    baseline:{snapshot:'clean-lab',checkpoint_id:'point'},readiness:report};
  const root='/api/simple/labs/runs/example',submissions=[];
  let mismatch=true;
  w.fetch=async(url,opts)=>{
    const result=data=>({ok:true,json:async()=>structuredClone(data)});
    if(url===root)return result(run);
    if(!url.startsWith(root+'/'))return fetch(url,opts);
    const body=JSON.parse(opts.body);
    assert.equal(opts.headers['X-Proxmate-Server'],run.server_id);
    const plan={id:'next',name:run.name,run_id:run.id,server_id:run.server_id};
    if(url===root+'/readiness/plan'){
      assert.deepEqual(body,{});
      return result({...plan,machines:[{...guest,credential_name:'Web login',vmid:mismatch?202:201}]});
    }
    if(url===root+'/readiness/run'){
      submissions.push(body);report.id='again';report.status='running';report.results=[];
      return result({id:'again'});
    }
    if(url===root+'/maintenance/plan'){
      assert.deepEqual(body,{operation:'reset-lab',checkpoint_id:'point'});
      return result({...plan,operation:body.operation,confirmation:run.name,snapshot:'clean-lab',dangerous:true,
        machines:[{...guest,action:'reset-lab',status:'running'}]});
    }
    if(url===root+'/maintenance/run'){
      submissions.push(body);
      return {ok:false,status:409,json:async()=>({error:'Stop before execution'})};
    }
    throw Error(url);
  };
  try{
    await w.openLabRun('example');
    assert.match($('.lab-progress').textContent,/Needs attention/);
    assert.match($('.lab-readiness .failed').textContent,/Website/);
    assert.match($('.lab-readiness .failed small').textContent,/Check localhost/);
    assert.equal($('[data-reset-lab]'),null);
    await click('[data-recheck]');
    assert.match($('#lab-error').textContent,/deployment changed/);
    assert.equal(submissions.length,0);
    await click('#lab-next');mismatch=false;
    await click('[data-recheck]');
    assert.match($('#lab-fields').textContent,/Web login/);
    await click('#lab-next');assert.equal(submissions.length,0);
    await click('#lab-fields [name=confirmed]');await click('#lab-next');
    assert.deepEqual(submissions,[{plan_id:'next',confirmed:true}]);
    assert.equal($('#lab-run').dataset.status,'running');
    Object.assign(report,{status:'succeeded',stale:true,checkpoint_saved:true});
    await click('#lab-next');
    assert.match($('.lab-progress').textContent,/Recheck needed/);
    assert.match($('.lab-readiness').textContent,/Verify guest logins/);
    await click('[data-reset-lab]');
    assert.match($('#lab-fields').textContent,/discards changes/);
    await click('#lab-fields [name=risk_confirmed]');
    $('#lab-fields [name=confirmation]').value='wrong';
    await click('#lab-next');assert.equal(submissions.length,1);
    $('#lab-fields [name=confirmation]').value=run.name;
    await click('#lab-next');
    assert.deepEqual(submissions[1],{plan_id:'next',confirmed:true,risk_confirmed:true,confirmation:run.name});
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('a deployment opens verified destinations, drops stale access on refresh and can be bookmarked',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const machines=['web','desk','db'].map((key,i)=>({key,name:key,mode:'create',node:'lab',vmid:i+301,owned:true,
    job_id:'job-'+i,after:[],platform:i===1?'windows':'linux',status:'succeeded',checks:i?['login']:['login','web']}));
  const run={workspace:true,id:'suite',name:'Example',server_id:f.server.id,status:'succeeded',machines};
  const root='/api/simple/labs/runs/suite';
  const access=machines.map((m,i)=>({key:m.key,job_id:m.job_id,identity:'recorded-'+i,reviewed_identity:'check-'+i,
    platform:m.platform,match:'matched',power:i===2?'stopped':'running',name:m.name,address:'192.0.2.'+(i+10)}));
  access[0].website=root+'/website?job_id=job-0';
  const info={id:run.id,server_id:run.server_id,checked_at:2,machines:access,practice:{company:'Test <Ltd>',employees:50,domain:'training.test'}};
  let calls=0;
  w.fetch=async(url,opts)=>{
    const result=data=>({ok:true,json:async()=>structuredClone(data)});
    if(url===root)return result(run);
    if(url===root+'/workspace'){
      calls++;
      assert.deepEqual(JSON.parse(opts.body),{});
      assert.equal(opts.headers['X-Proxmate-Server'],run.server_id);
      return result(info);
    }
    return fetch(url,opts);
  };
  try{
    w.location.hash='#labs/runs/suite';
    await f.settle();await f.settle();
    assert.equal(calls,1);
    assert.equal($('.lab-destinations h3').textContent,'Test <Ltd>');
    assert.equal($('.lab-destinations ltd'),null);
    const links=()=>[...doc.querySelectorAll('.lab-destinations a')].map(a=>a.getAttribute('href'));
    assert.equal(links().length,5);
    assert.equal(links()[0],access[0].website);
    assert.match(links()[1],/identity=recorded-0&kind=ssh/);
    assert.match(links()[3],/identity=recorded-1&kind=rdp/);
    assert.match(links()[4],/run_id=suite&job_id=job-1/);
    assert.equal($('.lab-history').open,false);
    delete access[1].address;access[1].address_changed=true;access[1].verified_at=50;
    machines[1].address='192.0.2.67';
    await click('#lab-next');
    assert.equal(links().length,4);
    assert.match($('.lab-destinations').textContent,/Address changed · expected 192\.0\.2\.67/);
    access[0].match='changed';access[1].power='stopped';
    await click('#lab-next');
    assert.equal(links().length,0);
    assert.equal($('[data-live-machine=web]'),null);
    assert.doesNotMatch($('.lab-destinations').textContent,/192\.0\.2/);
    assert.match($('.lab-destinations').textContent,/Identity changed/);
    info.server_id='other';
    await click('#lab-next');
    assert.match($('.lab-destinations').textContent,/deployment changed/);
    await click('#lab-close');
    assert.equal(w.location.hash,'#labs/runs');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('a partial lab keeps successful VMs, reviews cleanup and continues blocked work with explicit approval',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const machines=['ok','bad','tools'].map((key,i)=>({key,name:key,node:'lab',vmid:i+305,owned:i!==2,
    job_id:'job-'+i,mode:i===2?'existing':'create',after:i===2?['bad']:[],status:['succeeded','failed','blocked'][i]}));
  const run={workspace:true,id:'retry',name:'Practice',server_id:f.server.id,status:'failed',machines};
  const [ok,bad,existing]=machines;
  bad.retry_setup=true;
  const root='/api/simple/labs/runs/retry',submissions=[];
  const plan={id:'next',run_id:run.id,server_id:run.server_id,name:run.name};
  let mismatch=false;
  w.fetch=async(url,opts)=>{
    const result=data=>({ok:true,json:async()=>structuredClone(data)});
    if(url===root)return result(run);
    if(!url.startsWith(root+'/'))return fetch(url,opts);
    const body=JSON.parse(opts.body);
    if(url===root+'/workspace')return result({...run,machines:machines.map(m=>({...m,match:'unavailable'}))});
    if(url===root+'/maintenance/plan'){
      assert.deepEqual(body,{operation:'delete-partial',scope:'failed'});
      return result({...body,...plan,dangerous:true,confirmation:run.name,machines:[{...existing,action:'existing'},
        {...bad,action:body.operation,disks:['disk0'],snapshots:[]},{...ok,action:'keep'}]});
    }
    if(url===root+'/continue/plan'){
      if(body.setup)return result({...plan,existing:false,baseline:false,machines:[{...bad,tasks:[{name:'Set up',params:{}}],setup:true}]});
      return result({...plan,existing:true,baseline:false,machines:[{...existing,vmid:mismatch?800:307,
        tasks:[{name:'Finish',params:{folder:'User Tools'}}],credential_name:'Verified login'}]});
    }
    if(url===root+'/continue/run'){
      submissions.push(body);
      return result({...run,status:'queued',can_continue:false,machines:[ok,bad,{...existing,status:'queued'}]});
    }
    throw Error(url);
  };
  try{
    await w.openLabRun(run.id);
    assert.equal($('[data-continue]'),null);
    await click('[data-partial=failed]');
    assert.match($('.lab-power-review').textContent,/Keep successful machines/);
    assert.match($('.lab-power-review').textContent,/Existing VM · untouched/);
    assert.equal(doc.querySelectorAll('.lab-power-review .power-change').length,1);
    await click('[data-tools-back]');
    await click('[data-setup]');
    assert.match($('.lab-continue').textContent,/Finish setup on original VM/);
    bad.status='succeeded';delete bad.retry_setup;run.can_continue=true;
    await click('[data-continue-back]');
    mismatch=true;
    await click('[data-continue]');
    assert.match($('#lab-error').textContent,/deployment changed/);
    mismatch=false;
    await click('#lab-next');
    await click('[data-continue]');
    assert.match($('.lab-continue').textContent,/Verified login/);
    assert.match($('.lab-continue').textContent,/folder · User Tools/);
    await click('.lab-continue [name=confirmed]');
    await click('.lab-continue [name=risk_confirmed]');
    await click('#lab-next');
    assert.equal(submissions.length,0);
    await click('.lab-continue [name=existing_confirmed]');
    await click('#lab-next');
    assert.deepEqual(submissions,[{plan_id:'next',confirmed:true,risk_confirmed:true,existing_confirmed:true}]);
    assert.equal($('#lab-run').dataset.status,'queued');
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('lab networking keeps default placement and reviews private routes with their own approval',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const change=async(name,value)=>{
    const item=$('[name='+name+']');
    item.value=value;item.dispatchEvent(new w.Event('change',{bubbles:true}));await f.settle();
  };
  const pack={id:'server',name:'Web lab',scripts:{},machines:[
    {key:'web',os:'ubuntu',source:{kind:'cloud'},after:[],tasks:[],secret_inputs:[]}
  ]};
  const reviews=[],approved=[];
  const suggestion={node:'pve',management:'192.168.10.2',via:'192.168.10.10',subnet:'10.77.40.0/24',server_id:f.server.id};
  let stale=true;
  w.fetch=async(url,opts)=>{
    const result=data=>({ok:true,json:async()=>structuredClone(data)});
    if(url.endsWith('/labs/packs/server'))return result(pack);
    if(url.endsWith('/labs/network')){
      assert.deepEqual(JSON.parse(opts.body),{node:'pve'});
      return result({...suggestion,server_id:stale?'wrong':f.server.id});
    }
    if(url.endsWith('/labs/plan')){
      const request=JSON.parse(opts.body);reviews.push(request);
      const network=request.network?.mode==='isolated'?{...suggestion,...request.network,bridge:'pmabc123',
        zone:'pzabc123',gateway:'10.77.40.1',addresses:{web:'10.77.40.16'}}:request.network;
      const machine={name:'web',node:'pve',vmid:222,cores:1,memory:1024,disk:32,storage:'disks',bridge:network?.bridge||'vmbr0'};
      return result({id:'plan',server_id:f.server.id,name:pack.name,network,machines:[{key:'web',mode:'create',
        after:[],plan:{os:'ubuntu',machines:[machine],purpose:'vm',notes:[],tasks:[]}}]});
    }
    if(url.endsWith('/labs/run')){
      approved.push(JSON.parse(opts.body));return {ok:false,status:409,json:async()=>({error:'Test only'})};
    }
    return fetch(url,opts);
  };
  try{
    await w.openSavedPack('server');
    assert.equal($('[name=lab_network]').value,'existing');
    await click('#lab-next');
    assert.equal(reviews[0].network,undefined);
    await click('#lab-edit');
    await change('lab_network','dedicated');await change('lab_bridge','vmbr0');
    await click('#lab-next');
    assert.deepEqual(reviews[1].network,{mode:'dedicated',bridge:'vmbr0'});
    assert.equal(reviews[1].bindings.web.bridge,'vmbr0');
    assert.equal($('[name=network_confirmed]'),null);
    await click('#lab-edit');
    await change('lab_network','isolated');
    assert.match($('[data-network-note]').textContent,/Server changed/);
    stale=false;await click('[data-network-note] button');
    assert.equal($('[name=lab_subnet]').value,suggestion.subnet);
    assert.ok($('[name=lab_internet]').checked);
    await change('lab_first','10.77.40.16');await change('lab_dns','192.168.10.1');
    await click('#lab-next');
    assert.deepEqual(reviews[2].network,{mode:'isolated',subnet:suggestion.subnet,management:suggestion.management,
      first:'10.77.40.16',dns:'192.168.10.1',internet:true});
    assert.match($('.lab-network-summary').textContent,/10\.77\.40\.0\/24 via 192\.168\.10\.10/);
    await click('#lab-edit');
    assert.equal($('[name=lab_first]').value,'10.77.40.16');
    await click('#lab-next');await click('#lab-fields [name=confirmed]');await click('#lab-next');
    assert.equal(approved.length,0);
    assert.equal(doc.activeElement.name,'network_confirmed');
    await click('[name=network_confirmed]');await click('#lab-next');
    assert.deepEqual(approved,[{plan_id:'plan',confirmed:true,risk_confirmed:false,network_confirmed:true}]);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});

test('Test my lab binds peer machines, keeps employee sign-in manual and separates setup and test results',async()=>{
  const f=await fixture({},true),{w}=f,doc=w.document,fetch=w.fetch;
  const $=s=>doc.querySelector(s),click=async s=>{$(s).click();await f.settle()};
  const machines=['dc','office','web','files'].map((key,i)=>({key,name:'lab-'+key,node:'pve',job_id:'job-'+i,
    vmid:300+i,mode:'create',owned:true,after:[],status:'succeeded',platform:'windows',
    checks:[['domain','directory'],['member'],['member','web'],['member','shares']][i],expected_domain:'lab.test'}));
  const run={id:'office',name:'Small business',server_id:f.server.id,status:'succeeded',workspace:true,machines,
    readiness:{id:'setup',status:'succeeded',results:[{key:'dc',check:'login',label:'Guest sign-in',status:'passed'}]}};
  const root='/api/simple/labs/runs/office',submissions=[];
  const info={...run,checked_at:3,machines:machines.map(m=>({...m,match:'unavailable'})),
    practice:{company:'Acme & Co',controller:'dc',files:'lab-files',domain:'lab.test',employees:25}};
  const scenario={key:'office',check:'intranet',label:'Read the company intranet',peer:'web'};
  let mismatch=true;
  w.fetch=async(url,opts)=>{
    const result=data=>({ok:true,json:async()=>structuredClone(data)});
    if(url===root)return result(run);
    if(url===root+'/workspace')return result(info);
    if(url===root+'/readiness/plan'){
      assert.deepEqual(JSON.parse(opts.body),{mode:'experience'});
      assert.equal(opts.headers['X-Proxmate-Server'],run.server_id);
      return result({id:'review',mode:'experience',run_id:run.id,server_id:run.server_id,
        machines:machines.map((m,i)=>({...m,address:'192.0.2.'+(10+i),credential_name:'Login '+i})),
        scenarios:[{...scenario,peer:mismatch?'different':scenario.peer}]});
    }
    if(url===root+'/readiness/run'){
      submissions.push(JSON.parse(opts.body));
      run.experience={id:'test',status:'failed',checked_at:2,results:[{...scenario,status:'failed',hint:'Check DNS and port 80.'}]};
      return result({id:'test'});
    }
    return fetch(url,opts);
  };
  try{
    await w.openLabRun(run.id);await f.settle();
    assert.match($('.lab-practice').textContent,/amelia\.bennett@lab\.test/);
    assert.match($('.lab-practice').textContent,/lab-files\.lab\.test\\HR\\Welcome\.txt/);
    assert.match($('.lab-practice').textContent,/Disable Amelia/);
    await click('[data-test-lab]');
    assert.match($('#lab-error').textContent,/destination changed/);
    mismatch=false;
    await click('#lab-next');await click('[data-test-lab]');
    assert.match($('.lab-test-review').textContent,/lab-office → lab-web/);
    assert.match($('.lab-test-review').textContent,/Login 2/);
    await click('#lab-next');
    assert.equal(submissions.length,0);
    assert.equal(doc.activeElement.name,'confirmed');
    await click('[name=confirmed]');await click('#lab-next');
    assert.deepEqual(submissions,[{plan_id:'review',confirmed:true}]);
    assert.match($('.lab-experience').textContent,/Check DNS and port 80/);
    assert.match($('.lab-readiness').textContent,/Guest sign-in/);
    run.experience.stale=true;await click('#lab-next');
    assert.match($('.lab-experience').textContent,/Previous test results/);
    assert.match($('.lab-progress').textContent,/Test again/);
    run.retired_at=99;run.removed=machines.map(m=>m.key);
    run.network={mode:'isolated',bridge:'pm99ff00',node:'pve',zone:'pz99ff00',management:'192.168.1.1',
      via:'192.168.1.2',subnet:'10.77.40.0/24',gateway:'10.77.40.1',addresses:{web:'10.77.40.12',dc:'10.77.40.10'}};
    run.network_status='succeeded';await click('#lab-next');
    assert.match($('.lab-progress').textContent,/Network remains/);
    assert.match($('.lab-progress').textContent,/4 VMs removed/);
    assert.equal($('.lab-experience').textContent,'');
    assert.match($('.lab-network-summary').textContent,/lab-dc.*lab-web/);
    assert.ok($('[data-remove-network]'));
    run.network.removed_at=100;await click('#lab-next');
    assert.equal($('[data-remove-network]'),null);
    assert.match($('.lab-network-summary').textContent,/Remove the route/);
    assert.deepEqual(f.errors,[]);
  }finally{f.close()}
});
