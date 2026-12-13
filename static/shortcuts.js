/* Shortcuts open the same workspace or review flow as a click. */
function quickItems(){
  const items=[];
  const add=(title,detail,icon,open,terms='')=>items.push({title,detail,icon,open,terms});
  const guests=mgGuests().sort((a,b)=>Number(!!guestPreference(b).favourite)-Number(!!guestPreference(a).favourite)
    ||inventoryNames.compare(machineName(a),machineName(b)));
  for(const guest of guests){
    const {node,vmid}=guest;
    const detail=node+' · VM '+vmid+' · '+guest.status;
    add(machineName(guest),detail,guestIcon(guest),()=>openMachine({node,vmid},true),guestTags(guest).join(' '));
  }
  for(const link of document.querySelectorAll('#workspace-nav [data-view]')){
    const key=link.dataset.view;
    add(link.textContent.trim(),'Open workspace',link.querySelector('span.bi').className.split('bi-')[1],()=>navigateWorkspace(key),'go');
  }
  add('Lab blueprints','Choose an editable design','grid',()=>{location.hash='labs/blueprints'},'templates domain ubuntu');
  add('Windows domain lab','New controller and member','diagram-3',openDomainLab,'ad dc');
  add('Deployments','Check your labs','clock-history',()=>{location.hash='labs/runs'});
  add('Notifications','Recent activity','bell',openInbox);
  add('Help','Open the dashboard guide','question-circle',()=>window.open('/help','_blank','noopener'));
  for(const guest of guests){
    const {node,vmid}=guest, name=machineName(guest);
    if(guest.status==='running')add('Connect to '+name,'Choose a session · VM '+vmid,'display',()=>connectOptions(guest),'rdp ssh console');
    add('Troubleshoot '+name,'Check VM '+vmid,'tools',()=>openMachine({node,vmid},true,{section:'troubleshoot'}),'diagnose');
    add('Guest updates for '+name,'Review VM '+vmid,'arrow-repeat',()=>openGuestUpdates(guest),'patch');
    add('Snapshots for '+name,'Inspect VM '+vmid,'clock-history',()=>openMachine({node,vmid},true,{section:'snapshots'}));
  }
  return items;
}

function openQuickSearch(){
  const dialog=$('#quick-search'), input=dialog.querySelector('input'), results=$('#quick-results');
  if($('dialog[open]')||!serverInfo)return;
  const server=serverInfo.id;
  const items=quickItems();
  let active=0,visible=[];
  function select(index){
    const old=results.querySelector('[aria-selected=true]');
    if(old)old.setAttribute('aria-selected','false');
    active=index;
    const el=results.children[active];
    if(!el||!visible.length){input.removeAttribute('aria-activedescendant');return}
    el.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',el.id);
    el.scrollIntoView?.({block:'nearest'});
  }
  function draw(){
    const query=input.value.toLowerCase().trim(), words=query.split(/\s+/);
    const rank=item=>{
      const title=item.title.toLowerCase();
      if(title===query||item.detail.toLowerCase().includes('vm '+query+' ·'))return 0;
      if(title.startsWith(query))return 1;
      if(title.includes(query))return 2;
      return 3;
    };
    if(query){
      visible=items.filter(item=>{
        const haystack=[item.title,item.detail,item.terms].join(' ').toLowerCase();
        return words.every(word=>haystack.includes(word));
      }).sort((a,b)=>rank(a)-rank(b));
    }else{
      const vms=items.filter(item=>item.detail.includes(' · VM ')&&!item.title.startsWith('Connect to ')).slice(0,4);
      visible=[...vms,...items.filter(i=>['Create machine','Lab blueprints','Run scripts','Inventory','Health','Activity','Home'].includes(i.title))];
    }
    visible=visible.slice(0,60);
    results.innerHTML=visible.map((item,i)=>'<div role="option" id="quick-'+i+'" data-result="'+i+'" aria-selected="false">'+
      '<span class="bi bi-'+esc(item.icon)+'" aria-hidden="true"></span><strong>'+esc(item.title)+'</strong><small>'+esc(item.detail)+'</small></div>').join('')||
      '<p role="status">No matches. Try a VM name, tag, ID or workspace.</p>';
    select(0);
  }
  function choose(index){
    const choice=visible[index];
    if(!choice||server!==serverInfo?.id)return;
    dialog.close();toggleNav(false);
    choice.open();
  }
  results.onclick=event=>{
    const row=event.target.closest('[data-result]');
    if(row)choose(Number(row.dataset.result));
  };
  input.oninput=draw;
  input.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='Escape'){e.preventDefault();dialog.close();return}
    if(!visible.length)return;
    if(['ArrowUp','ArrowDown'].includes(e.key)){
      e.preventDefault();select((active+(e.key==='ArrowUp'?-1:1)+visible.length)%visible.length);
    }else if(e.key==='Enter'){e.preventDefault();choose(active)}
  };
  input.value='';
  dialog.showModal();draw();input.focus();
  if(!serverInfo.connected)return;
  const current=()=>dialog.open&&serverInfo?.id===server&&input.oninput===draw;
  Promise.allSettled([api('simple/labs/packs'),api('simple/recipes')]).then(([packs,recipes])=>{
    if(!current())return;
    if(Array.isArray(packs.value))for(const r of packs.value)items.push({title:r.name,detail:'Set up saved lab',icon:'box-seam',open:()=>openSavedPack(r.id)});
    if(Array.isArray(recipes.value))for(const r of recipes.value)items.push({title:r.name,detail:'Review saved build',icon:'layers',open:()=>repeatGuidedBuild(r,{recipe_id:r.id})});
    const chosen=visible[active];
    draw();
    if(visible.includes(chosen))select(visible.indexOf(chosen));
  });
}

$('#open-search').onclick=openQuickSearch;
$('[data-close-search]').onclick=()=>$('#quick-search').close();
$('#quick-search').addEventListener('close',()=>{
  if($('#quick-search').open)return;
  const input=$('#quick-search input');
  input.oninput=input.onkeydown=$('#quick-results').onclick=null;
  input.value='';$('#quick-results').replaceChildren();
});

document.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.repeat||event.altKey||$('dialog[open]')||
     event.target.closest?.('input,select,textarea,[contenteditable=true],.cm-editor'))return;
  const chord=event.ctrlKey||event.metaKey;
  if((chord&&event.key.toLowerCase()==='k')||(!chord&&event.key==='/')){
    event.preventDefault();openQuickSearch();
  }
});
