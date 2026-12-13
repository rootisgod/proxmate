const guestIcons = {
  'pc-display-horizontal':'Computer', windows:'Windows', ubuntu:'Ubuntu', terminal:'Terminal', server:'Server',
  'database':'Database', 'diagram-3':'Directory', 'folder2-open':'Files', 'globe2':'Web', 'cloud':'Cloud',
  'shield-check':'Security', 'router':'Network', 'code-square':'Development', 'house':'Home', 'flask':'Testing',
  'music-note-beamed':'Media', 'camera-video':'Video', 'controller':'Games'
};

function preference(kind){
  return localWorkspace.read(serverInfo?.id,kind);
}

function savePreference(kind,value){
  if(!localWorkspace.write(serverInfo.id,kind,value))showToast('Browser storage is unavailable. This change lasts until you close or reload the page.');
}

function guestPreference(guest){
  const saved=preference('machines')[machineKey(guest)];
  return saved?.name===machineName(guest)?saved:{};
}

function guestIcon(guest){
  const icon=guestPreference(guest).icon;
  return Object.hasOwn(guestIcons,icon)?icon:'pc-display-horizontal';
}

function maintenanceUntil(guest){
  const until=guestPreference(guest).until;
  return Number.isFinite(until)&&until>Date.now()?until:0;
}

function saveGuestPreference(guest,changes){
  const machines={...preference('machines')}, key=machineKey(guest);
  const entry={...guestPreference(guest),name:machineName(guest),...changes};
  if(entry.favourite||entry.icon||entry.until>Date.now())machines[key]=entry;
  else delete machines[key];
  savePreference('machines',machines);
}

function starButton(kind,key,name,on){
  const label=(on?'Remove from favourites':'Add to favourites')+' · '+name;
  return '<button type="button" class="star-button" data-star="'+kind+'" data-star-id="'+esc(key)+'" title="'+esc(label)+
    '" aria-label="'+esc(label)+'" aria-pressed="'+!!on+'"><i class="bi bi-star'+(on?'-fill':'')+'" aria-hidden="true"></i></button>';
}

function guestStar(guest){
  return starButton('machine',machineKey(guest),machineName(guest),guestPreference(guest).favourite);
}

function packStar(pack){
  return starButton('pack',pack.id,pack.name,preference('packs')[pack.id]===true);
}

function refreshPersonalisation(){
  if(view==='home'&&state)renderHome();
  if(view==='machines'&&state)updateMachineInventory();
  if(view==='machine'&&machinePage?.data&&currentMachine(machinePage)){
    const d=machinePage.data;
    const el=$('#machine-custom');
    if(el)el.innerHTML=guestShortcuts(d);
  }
  if(view==='labs'&&$('#lab-packs'))drawLabList($('#lab-packs'),'packs');
  if(view==='health')$('#lab-report')?.refreshMaintenance?.();
}

function guestShortcuts(vm){
  const until=maintenanceUntil(vm);
  return guestStar(vm)+'<button type="button" data-personalise title="Icon and maintenance mode">'+
    '<i aria-hidden="true" class="bi bi-'+guestIcon(vm)+'"></i> '+(until?'Maintenance until '+esc(new Date(until).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})):'Personalise')+'</button>';
}

function personaliseGuest(page){
  const vm=page.data, current=guestIcon(vm), until=maintenanceUntil(vm);
  const icons=Object.entries(guestIcons).map(([key,label])=>
    '<label title="'+label+'"><input type="radio" name="icon" value="'+key+'" aria-label="'+label+'" '+(key===current?'checked':'')+'>'+
    '<i class="bi bi-'+key+'" aria-hidden="true"></i></label>').join('');
  const choices=[...(until?[['keep','Keep until '+new Date(until).toLocaleString()]]:[]),['0','Off'],['1','1 hour'],['4','4 hours'],['24','1 day']];
  mgDialog('Personalise '+machineName(vm),
    '<fieldset class="icon-choices"><legend>Machine icon</legend>'+icons+'</fieldset>'+
    mgSelect('maintenance','Maintenance mode',choices,choices[0][0])+
    '<p>Hide routine findings for this VM in Health while you work. Urgent and incomplete checks stay visible. Jobs and timers keep running.</p>'+
    '<p>These choices apply in this browser on this server.</p>',async values=>{
      if(!currentMachine(page))throw Error('The machine changed. Reopen it from Inventory.');
      const hours=Number(values.maintenance);
      saveGuestPreference(vm,{icon:values.icon==='pc-display-horizontal'?'':values.icon,
        until:values.maintenance==='keep'?until:hours>0?Date.now()+hours*3600000:0});
      $('#manage-dialog').close();
      refreshPersonalisation();
    });
}

document.addEventListener('click',event=>{
  if(event.target.closest('[data-personalise]')&&machinePage&&currentMachine(machinePage))return personaliseGuest(machinePage);
  const button=event.target.closest('[data-star]');
  if(!button||!serverInfo?.connected)return;
  const key=button.dataset.starId;
  const turnOn=button.getAttribute('aria-pressed')!=='true';
  if(button.dataset.star==='machine'){
    const vm=mgGuests().find(g=>machineKey(g)===key);
    if(!vm)return;
    saveGuestPreference(vm,{favourite:turnOn});
  }else{
    const pins={...preference('packs')};
    if(turnOn)pins[key]=true;else delete pins[key];
    savePreference('packs',pins);
  }
  refreshPersonalisation();
  const next=[...document.querySelectorAll('[data-star]')].find(el=>el.dataset.star===button.dataset.star&&el.dataset.starId===key);
  (next||$('#content')).focus({preventScroll:true});
});

window.addEventListener('workspacepreferences',()=>{
  if(serverInfo?.connected&&!$('dialog[open]'))refreshPersonalisation();
});
