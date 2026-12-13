/* Convenience only. Never use a shortcut as proof of VM identity or ownership. */
const localWorkspace = (() => {
  const cache=new Map();
  const key=(server,kind)=>'proxmate.workspace.v1.'+server+'.'+kind;
  function read(server,kind){
    const id=key(server,kind);
    if(!cache.has(id)){
      let value;
      try{value=JSON.parse(localStorage.getItem(id))}catch{}
      cache.set(id,value&&typeof value==='object'&&!Array.isArray(value)?value:{});
    }
    return cache.get(id);
  }
  function write(server,kind,value){
    const id=key(server,kind);
    cache.set(id,value);
    try{localStorage.setItem(id,JSON.stringify(value));return true}catch{return false}
  }
  function connected(server,guest,kind){
    if(!server||!guest.node||!guest.vmid||!guest.name)return;
    const id=guest.node+':'+guest.vmid;
    const entries={...read(server,'recent'),[id]:{name:guest.name,kind,when:Date.now()}};
    const newest=Object.entries(entries).sort((a,b)=>Number(b[1]?.when)-Number(a[1]?.when)).slice(0,8);
    write(server,'recent',Object.fromEntries(newest));
  }
  window.addEventListener('storage',event=>{
    if(event.key===null)cache.clear();
    else cache.delete(event.key);
    if(event.key===null||event.key.startsWith('proxmate.workspace.v1.')){
      window.dispatchEvent(new Event('workspacepreferences'));
    }
  });
  return {read,write,connected};
})();
