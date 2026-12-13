// Only ISO images for the selected Proxmox storage may use this upload path.
const isoHashField=()=>wf('sha256','Expected SHA-256 (optional)','','text','pattern="[0-9a-fA-F]{64}" spellcheck="false" autocomplete="off"');

async function stageIso(file,hash,progress,stage){
  const prepared=await api('simple/media/uploads',{filename:file.name,size:file.size,sha256:hash});
  const base='simple/media/uploads/'+encodeURIComponent(prepared.upload_id);
  stage.cancel=()=>{
    stage.cancel=null;
    return api(base+'/cancel',{}, {'X-Proxmate-Server':stage.server}).catch(()=>{});
  };
  let offset=0;
  try{
    while(offset<file.size){
      if(!stage.active())throw Error('Upload cancelled.');
      const chunk=file.slice(offset,offset+prepared.chunk_size);
      let response;
      for(let attempt=0;attempt<2;attempt++){
        try{
          response=await fetch('/api/'+base+'/chunk',{method:'POST',headers:{
            'Content-Type':'application/octet-stream','X-Upload-Offset':String(offset),'X-CSRF-Token':csrf,
            'X-Proxmate-Server':stage.server},body:chunk,signal:stage.control.signal});
          break;
        }catch(error){if(attempt||!stage.active())throw error}
      }
      const result=await response.json();
      if(!response.ok)throw Error(result.error||'The dashboard could not accept this ISO.');
      if(result.offset!==offset+chunk.size)throw Error('The upload position changed. Start the upload again.');
      offset=result.offset;
      progress.value=offset/file.size;
      progress.nextElementSibling.textContent=mediaSize(offset)+' of '+mediaSize(file.size)+' · '+Math.floor(progress.value*100)+'%';
    }
    return prepared.upload_id;
  }catch(error){
    await stage.cancel?.();
    throw error;
  }
}

function evaluationNotes(){
  return '<div class="iso-evaluation"><strong>Windows Server 2025 Evaluation</strong>'+
    '<p>For evaluation and testing only. The trial expires after 180 days. Activate online within 10 days to avoid automatic shutdown.</p>'+
    '<a target="_blank" rel="noopener noreferrer" href="https://www.microsoft.com/en-us/evalcenter/evaluate-windows-server-2025">Register with Microsoft ↗</a> · '+
    '<a target="_blank" rel="noopener noreferrer" href="https://www.microsoft.com/content/dam/microsoft/usetm/documents/windows-server/2025-datacenter-and-standard/retail/UseTerms_Retail_WindowsServer2025_DatacenterAndStandard_English.pdf#page=8">See evaluation terms ↗</a></div>';
}

function isoReview(plan,active,refresh,stage){
  const action=plan.operation;
  const label={'iso-delete':'Delete ISO','iso-download':'Download ISO','iso-upload':'Save to storage','iso-checksum':'Calculate SHA-256'}[action];
  const hash=plan.sha256?'<div class="iso-hash"><small>'+(plan.published_sha256?'Publisher SHA-256':
    plan.supplied_sha256?'SHA-256 matched':'SHA-256')+'</small><code>'+esc(plan.sha256)+'</code></div>':'';
  const notes=action==='iso-download'&&!plan.sha256?'<p class="iso-warning">The publisher has no ISO hash in this feed. Proxmate will calculate SHA-256, but cannot compare it to a publisher value.</p>':'';
  const body='<div class="iso-summary">'+workspaceArtwork('media','page-symbol')+'<div><strong>'+esc(plan.filename)+'</strong>'+
    '<p>'+esc(plan.node)+' · '+esc(plan.volume||plan.source)+(plan.size?' · '+mediaSize(plan.size):'')+'</p></div></div>'+
    (plan.url?'<p>Download from <strong>'+esc(new URL(plan.url).hostname)+'</strong> over HTTPS.</p>':'')+hash+notes+
    (plan.evaluation_page?evaluationNotes()+wc('evaluation_confirmed','I registered with Microsoft and will use this ISO for evaluation under the applicable terms.'):'')+
    (action==='iso-delete'?'<p>This permanently removes the ISO from Proxmox storage. Proxmate will check attachments again before removal.</p>'+
      wc('risk_confirmed','Remove this ISO from storage.')+wf('confirmation','Type <strong>'+esc(plan.confirmation)+'</strong> to confirm','','text','required autocomplete="off"'):
      '<p>'+(action==='iso-checksum'?'The checksum and any comparison will appear in the job log.':
        'Existing files will be kept. Follow progress in Activity. Once saved, check the media before creating a VM.')+'</p>');
  const submit=async values=>{
    if(!active())throw Error('The selected server changed. Reopen ISO library.');
    if(plan.dangerous&&(!values.risk_confirmed||values.confirmation!==plan.confirmation))throw Error('Confirm deletion and type the exact filename.');
    if(plan.evaluation_page&&!values.evaluation_confirmed)throw Error('Confirm registration and evaluation use first.');
    const result=await api('simple/media/run',{plan_id:plan.id,confirmed:true,risk_confirmed:!!values.risk_confirmed,
      confirmation:values.confirmation,evaluation_confirmed:values.evaluation_confirmed});
    if(stage)stage.queued=true;
    if(!active()||mgSave!==submit)return;
    $('#manage-dialog').close();
    openJobLog(result.id,label);
    $('#editor').addEventListener('close',()=>{if(active())refresh()},{once:true});
  };
  mgDialog('Review ISO operation',body,submit,label);
}

function addIso(listing,active,refresh,source=''){
  const stores=listing.destinations||[];
  if(!stores.length){
    mgDialog('Add ISO','<p>No active ISO storage was found on this node. Check the storage settings or choose another node.</p>',
      ()=>$('#manage-dialog').close(),'Close');
    return;
  }
  function show(download,storage){
    const choices=(listing.downloads||[]).map(item=>[item.id,item.label]);
    const controls='<div class="iso-source"><button type="button" aria-pressed="'+!download+'">From computer</button>'+
      '<button type="button" aria-pressed="'+download+'">Download</button></div>';
    const file=download?mgSelect('source','Official installer or drivers',choices,source)+
      '<div id="iso-terms"></div><p class="subtle" id="iso-publisher"></p>':'<label>ISO file<input type="file" accept=".iso" name="image" required></label>'+
      '<p>Up to 16 GiB. Keep this tab open while the file is staged on Proxmate. Closing the dialog discards the temporary copy.</p>';
    const destination=mgSelect('storage','Destination on '+esc(listing.node),stores.map(s=>[s.storage,s.storage+
      (Number.isFinite(s.available_bytes)?' · '+inventorySize(s.available_bytes)+' free':'')]),storage);
    const stage={server:serverInfo.id,control:new AbortController(),queued:false,active:()=>active()&&mgSave===submit&&$('#manage-dialog').open};
    const submit=async values=>{
      const upload={node:listing.node,storage:values.storage,operation:download?'download':'upload'};
      const progress=$('#iso-copy-progress');
      if(!stage.active())throw Error('The ISO library changed. Reopen the file picker.');
      const chosen=$('#manage-form').elements.image?.files[0];
      if(!download&&(!chosen||!chosen.name.toLowerCase().endsWith('.iso')))throw Error('Choose an ISO image.');
      const space=stores.find(s=>s.storage===values.storage)?.available_bytes;
      if(!download&&Number.isFinite(space)&&chosen.size>space)throw Error('Choose storage with more free space.');
      const controls=[...$('#manage-fields').querySelectorAll('input,select,button')];
      controls.forEach(c=>c.disabled=true);
      try{
        if(download){
          upload.source=values.source;upload.sha256=values.sha256.trim();
          $('#manage-submit').textContent='Checking release…';
        }else{
          progress.parentElement.hidden=false;
          $('#manage-submit').textContent='Uploading…';
          upload.upload_id=await stageIso(chosen,values.sha256.trim(),progress,stage);
        }
        if(!stage.active())return;
        const plan=await api('simple/media/plan',upload);
        if(stage.active())isoReview(plan,active,refresh,stage);
      }catch(error){
        await stage.cancel?.();
        throw error;
      }finally{
        if(stage.active()){
          controls.forEach(c=>c.disabled=false);progress.parentElement.hidden=true;
          $('#manage-submit').textContent=download?'Review download':'Upload for review';
        }
      }
    };
    mgDialog('Add ISO',controls+file+destination+isoHashField()+
      '<div hidden class="iso-progress"><progress id="iso-copy-progress" aria-label="ISO upload" max="1" value="0"></progress><small role="status">Starting upload…</small></div>',
      submit,download?'Review download':'Upload for review');
    const fields=$('#manage-form').elements;
    const switcher=$('#manage-fields .iso-source');
    switcher.children[Number(!download)].onclick=()=>show(!download,fields.storage.value);
    if(download){
      fields.source.onchange=()=>{
        const item=listing.downloads.find(option=>option.id===fields.source.value);
        $('#iso-terms').innerHTML=item?.evaluation_page?evaluationNotes():'';
        $('#iso-publisher').textContent=item?item.origin+' · '+(item.published_sha256?'Checks the publisher’s SHA-256 before upload.':'Supply an independent hash to verify the ISO.'):'';
      };
      fields.source.onchange();
    }
    $('#manage-dialog').addEventListener('close',()=>{
      stage.control.abort();
      if(!stage.queued)stage.cancel?.();
    },{once:true});
  }
  show(!!source);
}

async function isoDetails(listing,file,active,refresh){
  const wait=()=>{};
  const base={node:listing.node,source:file.id};
  mgDialog('ISO details','<p role="status">Checking guest, template and snapshot references…</p>',wait,'Checking…');
  setButtonBusy($('#manage-submit'),true);
  try{
    const check=await api('simple/media/usage',base);
    if(!active()||mgSave!==wait)return;
    const usage=check.users.map(u=>vmRow(u.name+' · VM '+u.vmid,u.node+' · '+u.slot+' · '+u.state+
      (u.template?' · Template':''))).join('');
    const summary='<div class="iso-summary">'+workspaceArtwork('media','page-symbol')+'<div><strong>'+esc(file.name)+
      '</strong><p>'+esc(file.storage||'Mounted folder')+' · '+esc(mediaSize(file.bytes))+'</p></div></div>'+
      usage+'<p>'+esc(check.reason||'No VM, template or retained snapshot references this ISO.')+'</p>';
    const review=async(operation,sha256)=>{
      const plan=await api('simple/media/plan',{...base,operation,sha256});
      if(active()&&mgSave===submit)isoReview(plan,active,refresh);
    };
    const submit=values=>review('checksum',values.sha256.trim());
    mgDialog('ISO details',summary+isoHashField()+(check.can_delete?
      '<button class="iso-delete" type="button">Review deletion</button>':''),submit,'Review checksum');
    const deletion=$('#manage-fields .iso-delete');
    if(deletion)deletion.onclick=()=>withBusyButton(deletion,async()=>{
      try{await review('delete')}catch(error){if(mgSave===submit)$('#manage-error').textContent=error.message}
    });
  }catch(error){
    if(mgSave===wait)mgDialog('ISO details','<p role="alert">'+esc(error.message)+'</p>',()=>$('#manage-dialog').close(),'Close');
  }
}
