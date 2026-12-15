/* Machine creation and the last readiness pass are separate parts of a deployment. */
function labStatus(run) {
  if(['queued','running'].includes(run.network_cleanup_status))return {status:run.network_cleanup_status,label:'Removing network'};
  if(['queued','running'].includes(run.network_status))return {status:run.network_status,label:'Preparing network'};
  if(['failed','interrupted'].includes(run.network_status))return {status:run.network_status,label:'Check network'};
  if(run.retired_at){
    if(labNetworkRemains(run))return {status:'stale',label:'Network remains'};
    return {status:'retired',label:'Removed'};
  }
  if(['queued','running','waiting'].includes(run.experience?.status))return {status:run.experience.status,label:'Testing lab'};
  const report = run.status === 'succeeded' && run.readiness;
  if(run.experience&&(!report||report.status==='succeeded'&&!report.stale)){
    if(run.experience.stale)return {status:'stale',label:'Test again'};
    if(run.experience.status==='succeeded')return {status:'succeeded',label:'Tests passed'};
    return {status:'failed',label:'Test needs attention'};
  }
  if (!report) return {status:run.status,label:run.status};
  if (report.stale) return {status:'stale',label:'Recheck needed'};
  const labels = {queued:'Checks queued',running:'Checking lab',waiting:'Waiting for checks',
    succeeded:'Checks passed',failed:'Needs attention',interrupted:'Checks interrupted',blocked:'Checks blocked'};
  return {status:report.status,label:labels[report.status] || report.status};
}

function drawLabReadiness(panel, run) {
  const area = panel.querySelector('.lab-readiness'), report = run.readiness;
  area.replaceChildren();
  if (!report || run.retired_at || run.removed?.length) return;
  const roles = run.machines.filter(m => m.checks?.length);
  const total = roles.reduce((n,m) => n + m.checks.length,0), passed = report.results.filter(r => r.status === 'passed').length;
  const building = run.status !== 'succeeded';
  const pending = ['queued','running','waiting'].includes(report.status);
  const stale = report.stale;
  const heading = stale ? 'Previous results' : building ? 'Readiness checks' : passed + ' of ' + total + ' checks passed';
  const stamp = report.checked_at ? '<small>' + esc(labWhen(report.checked_at)) + '</small>' : '';
  const note = stale ? 'The lab was restored. Verify guest logins in Inventory, then run the checks again.' :
    building ? (['failed','interrupted'].includes(run.status) ? 'The build did not finish. Check the machine logs.' :
      'Checks start when all machines and scripts finish.') :
    pending ? (total === passed && run.baseline && !report.checkpoint_saved ? 'Preparing the clean reset point…' : 'Checking the lab…') :
    report.status !== 'succeeded' ? (passed === total ? 'The final step did not finish. Review the log before using the lab.' :
      'Check the items below, then try again without rebuilding.') : '';
  const rows = roles.map(m => {
    const results = report.results.filter(r => r.key === m.key);
    return '<div class="lab-check-row"><strong>' + esc(m.name) + '</strong><div>' + (results.length ? results.map(r =>
      '<span class="lab-result ' + esc(r.status) + '"><i aria-hidden="true" class="bi bi-' +
      ({passed:'check-circle',failed:'exclamation-circle',skipped:'dash-circle'}[r.status] || 'circle') + '"></i> ' +
      esc(r.label) + '<span>' + esc(r.status) + '</span>' +
      (r.hint && !stale ? '<small>' + esc(r.hint) + '</small>' : '') + '</span>').join('') :
      '<small>' + m.checks.length + (m.checks.length === 1 ? ' check' : ' checks') +
      (pending ? ' pending' : ' not run') + '</small>') + '</div></div>';
  }).join('');
  const saved = run.baseline && report.checkpoint_saved;
  const point = run.baseline ? '<div class="lab-point-status"><span class="bi bi-camera" aria-hidden="true"></span><span>' +
    (saved ? 'Clean reset point · ' + esc(run.baseline.snapshot) : pending && !stale ?
      'A reset point will be saved after the first successful setup.' : 'No clean reset point is available. Save a new checkpoint in Lab tools.') +
    '</span>' + (saved && !pending ? '<button type="button" data-reset-lab>Reset lab…</button>' : '') + '</div>' : '';
  area.innerHTML = '<header><div><h3>' + heading + '</h3>' + stamp + '</div>' +
    '<button type="button" data-log="' + esc(report.id) + '" data-job-label="Lab checks">View log</button>' +
    (!building && !pending && !run.can_continue ? '<button type="button" data-recheck>Check again…</button>' : '') +
    '</header>' + (note ? '<p>' + note + '</p>' : '') + (building ? '' : rows) + point;
  const reset = area.querySelector('[data-reset-lab]'), recheck = area.querySelector('[data-recheck]');
  if (reset) reset.onclick = () => reviewLabMaintenance(run,{operation:'reset-lab',checkpoint_id:run.baseline.checkpoint_id});
  if (recheck) recheck.onclick = () => reviewLabChecks(run);
}

async function reviewLabChecks(run) {
  const path = 'simple/labs/runs/' + encodeURIComponent(run.id) + '/readiness/';
  const back = () => showLabRun(run);
  const loading = labStep('Check lab again','<p role="status">Checking machine identities and saved logins…</p>','Back to deployment','',back);
  try {
    const [plan,features] = await Promise.all([api(path+'plan',{}),labFeatures()]);
    if (!labActive(loading)) return;
    const roles = run.machines.filter(m => m.checks?.length);
    if (!plan.id || plan.server_id !== serverInfo.id || plan.run_id !== run.id || plan.machines.length !== roles.length ||
        !roles.every((m,i) => ['key','vmid','node','name','job_id','platform','expected_domain'].every(k => m[k] === plan.machines[i][k]) &&
          JSON.stringify(m.checks) === JSON.stringify(plan.machines[i].checks))) {
      throw Error('The deployment changed. Open the lab and review again.');
    }
    const cards = plan.machines.map(m => '<fieldset><legend>' + esc(m.name) + '</legend><p>' +
      esc(m.node) + ' / VM ' + esc(m.vmid) + ' · ' + esc(m.credential_name) + (m.expected_domain ? ' · ' + esc(m.expected_domain) : '') + '</p>' +
      labCheckLabels(m.checks,features) + '</fieldset>').join('');
    const area = labStep('Check ' + run.name + ' again','<p>Use the listed logins to check these running machines. ' +
      'The checks leave settings, power and snapshots unchanged.</p>' + cards +
      wc('confirmed','Run these checks on the listed machines.') + '<button type="button" data-back>Back to deployment</button>',
      'Run checks','Queuing checks…',async fields => {
        if (serverInfo.id !== plan.server_id) throw Error('Reopen this deployment on the original server.');
        const job = await api(path+'run',{plan_id:plan.id,confirmed:true});
        if (!labActive(fields)) return;
        showLabRun({...run,readiness:{id:job.id,status:'queued',results:[],checkpoint_saved:run.readiness.checkpoint_saved}});
        await updateLabRun($('#lab-run'));
      },labApprovals('Confirm the listed machines and checks.'));
    area.querySelector('[data-back]').onclick = back;
  } catch (error) {
    if (labActive(loading)) {
      loading.replaceChildren();
      $('#lab-error').textContent = error.message;
    }
  }
}
