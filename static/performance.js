// A shared cursor keeps CPU, memory, storage and network readings aligned.
function transferRate(n){
  if(!Number.isFinite(n))return '—';
  const unit=Math.min(4,Math.max(0,Math.floor(Math.log2(Math.max(1,n))/10)));
  return inventoryNumber.format(n/1024**unit)+' '+['B','KiB','MiB','GiB','TiB'][unit]+'/s';
}

function performanceChart(def,points){
  const {title,icon,series,format}=def;
  const max=Math.max(def.ceiling||0,...series.flatMap(s=>points.map(p=>p[s.key]||0)));
  const available=points.some(p=>series.some(s=>Number.isFinite(p[s.key])));
  const line=(s,index)=>{
    const paths=[];
    let segment;
    points.forEach((point,i)=>{
      if(!Number.isFinite(point[s.key])){segment=null;return}
      if(!segment){segment=[];paths.push(segment)}
      segment.push((i*500/Math.max(points.length-1,1)).toFixed(2)+','+(105-100*point[s.key]/(max||1)).toFixed(2));
    });
    return paths.map(coords=>'<polyline class="trace trace-'+index+'" vector-effect="non-scaling-stroke" points="'+
      coords.join(' ')+(coords.length===1?' '+coords[0]:'')+'"/>').join('');
  };
  const svg='<svg class="performance-chart" viewBox="0 0 500 110" preserveAspectRatio="none" aria-label="'+esc(title)+' over time" role="img">'+
    '<path class="scale" d="M0 5H500 M0 55H500 M0 105H500"/>'+series.map(line).join('')+
    '<line class="time-marker" x1="500" x2="500" y1="0" y2="110" vector-effect="non-scaling-stroke"/></svg>';
  return vmPanel(title,icon,'<small>'+(available?'Scale to '+esc(format(max)):'No samples')+'</small>',
    '<div class="performance-stats">'+series.map((s,j)=>'<span class="legend-'+j+'">'+s.label+
    ' <strong data-reading="'+s.key+'">—</strong></span>').join('')+'</div>'+
    (available?svg:'<p class="no-series">No data reported in this period.</p>'),'performance-card');
}

function showPerformance(host,samples){
  if(!samples.length){host.textContent='No performance history is available for this period.';return}
  const definitions=[
    {title:'CPU',icon:'cpu',series:[{key:'cpu',label:'Usage'}],format:n=>inventoryNumber.format(n*100)+'%',ceiling:1},
    {title:'Memory',icon:'memory',series:[{key:'mem',label:'Used'},{key:'maxmem',label:'Allocated'}],format:inventorySize},
    {title:'Disk activity',icon:'device-hdd',series:[{key:'diskread',label:'Read'},{key:'diskwrite',label:'Write'}],format:transferRate},
    {title:'Network',icon:'arrow-left-right',series:[{key:'netin',label:'In'},{key:'netout',label:'Out'}],format:transferRate}
  ];
  const date=i=>new Date(samples[i].time*1000).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
  const last=samples.length-1;
  host.innerHTML='<div class="vm-grid">'+definitions.map(def=>performanceChart(def,samples)).join('')+'</div>'+
    '<div class="performance-time"><output for="sample-time"></output><input type="range" aria-label="Time in history" id="sample-time" min="0" max="'+last+'">'+
    '<div><small>'+esc(date(0))+'</small><small>'+esc(date(last))+'</small></div></div>';
  const slider=host.querySelector('input');
  function highlight(i){
    slider.value=String(i);
    slider.setAttribute('aria-valuetext',date(i));
    host.querySelector('output').textContent=date(i);
    for(const def of definitions)for(const series of def.series){
      const n=samples[i][series.key];
      host.querySelector('[data-reading="'+series.key+'"]').textContent=Number.isFinite(n)?def.format(n):'—';
    }
    for(const marker of host.querySelectorAll('.time-marker')){
      const x=i*500/(last||1);marker.setAttribute('x1',x);marker.setAttribute('x2',x);
    }
  }
  slider.oninput=()=>highlight(Number(slider.value));
  host.querySelectorAll('svg').forEach(svg=>{
    svg.onpointermove=svg.onpointerdown=e=>{
      const bounds=svg.getBoundingClientRect();
      if(bounds.width)highlight(Math.max(0,Math.min(last,Math.round(last*(e.clientX-bounds.left)/bounds.width))));
    };
  });
  const recent=samples.findLastIndex(p=>definitions.some(def=>def.series.some(s=>Number.isFinite(p[s.key]))));
  highlight(recent<0?last:recent);
}

async function drawPerformance(page){
  const period=page.timeframe||'hour';
  const periods=[['hour','Hour'],['day','Day'],['week','Week'],['month','Month'],['year','Year']];
  const section=$('#vm-section');
  section.innerHTML='<div class="vm-period"><div class="row-actions" aria-label="Performance period">'+periods.map(([value,label])=>
    '<button type="button" data-period="'+value+'" aria-pressed="'+(period===value)+'">'+label+'</button>').join('')+
    '</div><button type="button" data-reload-metrics><i class="bi bi-arrow-clockwise" aria-hidden="true"></i> Refresh</button></div>'+
    '<div id="vm-performance"><p role="status">Reading performance history…</p></div>'+
    '<p class="subtle">Proxmox averages in local time. Gaps indicate missing samples. History follows this VM ID, including any earlier guest that used it.</p>';
  const host=$('#vm-performance');
  for(const button of section.querySelectorAll('button'))button.onclick=()=>{
    page.timeframe=button.dataset.period||period;
    drawPerformance(page);
    $('#vm-section [data-period="'+page.timeframe+'"]')?.focus();
  };
  try{
    const result=await api('simple/machine/metrics',{...page.target,identity:page.data.identity,timeframe:period});
    if(currentMachine(page)&&host.isConnected)showPerformance(host,result.samples);
  }catch(error){if(host.isConnected)host.textContent=error.message}
}
