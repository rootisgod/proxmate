/* A lab step owns its fields, including any fresh credentials, until replaced or closed. */
function labActive(fields) {
  return fields.isConnected && $('#lab-dialog').open;
}

function labStage(stage, packId) {
  const steps = $('#lab-steps');
  steps.hidden = !stage;
  steps.inert = false;
  const labels = ['Design', 'Set up', 'Review'];
  if (stage === 2 && packId) {
    labels[0] = buildButton('Edit a copy',() => {
      const entered = [...$('#lab-fields').querySelectorAll('input[type=password]')].some(input => input.value);
      if (entered && !window.confirm('Edit a copy of the saved lab? You’ll need to choose the destination and enter passwords again.')) return;
      return openLabDesigner(packId);
    });
  }
  if (stage === 3) labels[1] = buildButton('Set up',() => $('#lab-edit').click());
  renderWizardSteps(steps,stage - 1,labels);
  $('#lab-setup').hidden = stage !== 1;
  $('#lab-next').classList.toggle('primary',stage !== 1);
  $('#lab-edit').hidden = stage !== 3;
  $('#lab-edit').onclick = null;
  $('#lab-missing').hidden = true;
  $('#lab-missing').disabled = false;
  $('#lab-missing').onclick = null;
}

// Put focus on the first missing acknowledgement before the form becomes inert.
function labApprovals(message) {
  return fields => {
    const missing = fields.querySelector('input[type=checkbox]:not(:checked)');
    if (!missing) return true;
    $('#lab-error').textContent = typeof message === 'function' ? message(missing.name) : message;
    missing.scrollIntoView?.({block:'center'});
    missing.focus();
    return false;
  };
}

function labStep(title, html, next, progress, submit, validate) {
  const dialog = $('#lab-dialog'), form = $('#lab-form');
  const fields = document.createElement('div');
  fields.innerHTML = html;
  $('#lab-fields').replaceChildren(fields);
  $('#lab-fields').scrollTop = 0;
  labStage(0);
  form.noValidate = !!validate;
  $('#lab-title').textContent = title;
  $('#lab-next').textContent = next;
  setButtonBusy($('#lab-next'),false);
  setButtonBusy($('#lab-setup'),false);
  $('#lab-status').textContent = '';
  $('#lab-error').textContent = '';
  form.onsubmit = async event => {
    event.preventDefault();
    if ($('#lab-next').disabled || (validate && !validate(fields))) return;
    setButtonBusy($('#lab-next'),true);
    setButtonBusy($('#lab-setup'),true);
    $('#lab-edit').disabled = true;
    $('#lab-steps').inert = true;
    $('#lab-missing').disabled = true;
    fields.inert = true;
    $('#lab-error').textContent = '';
    $('#lab-status').textContent = progress;
    try { await submit(fields,event.submitter); }
    catch (error) { if (labActive(fields)) $('#lab-error').textContent = error.message; }
    finally {
      if (labActive(fields)) {
        fields.inert = false;
        setButtonBusy($('#lab-next'),false);
        setButtonBusy($('#lab-setup'),false);
        $('#lab-edit').disabled = false;
        $('#lab-steps').inert = false;
        $('#lab-missing').disabled = false;
        $('#lab-status').textContent = '';
      }
    }
  };
  $('#lab-edit').disabled = false;
  if (!dialog.open) dialog.showModal();
  $('#lab-title').focus();
  return fields;
}

$('#lab-close').onclick = () => $('#lab-dialog').close();
$('#lab-dialog').addEventListener('close', () => {
  if ($('#lab-dialog').open) return; // A native close event can arrive after another pack has opened.
  if (deploymentRoute() && deploymentRoute()===$('#lab-dialog').dataset.route) history.replaceState({},'','#labs/runs');
  delete $('#lab-dialog').dataset.route;
  $('#lab-form').onsubmit = null;
  labStage(0);
  $('#lab-fields').replaceChildren();
  $('#lab-error').textContent = '';
  $('#lab-status').textContent = '';
});

async function selectLabBuilds() {
  const fields = labStep('Choose saved builds', '<p>Loading saved builds…</p>', 'Continue', '', () => {});
  $('#lab-next').disabled = true;
  try {
    const recipes = await api('simple/recipes');
    if (!labActive(fields)) return;
    if (!recipes.length) {
      fields.textContent = 'Save a guided build from its review or job log to include it in a lab pack.';
      return;
    }
    labStep('Choose saved builds', '<p>Select the builds to include in this lab pack.</p>' +
      recipes.map((r, i) => wc('recipe-' + i, esc(r.name))).join(''), 'Continue', '', area => {
        const sources = recipes.flatMap((r, i) => area.querySelector('[name="recipe-' + i + '"]').checked ?
          [{name:r.name, source:{recipe_id:r.id}}] : []);
        if (!sources.length) throw Error('Choose at least one saved build.');
        composeLab(sources);
      });
  } catch (error) { if (labActive(fields)) $('#lab-error').textContent = error.message; }
}

function suggestedLabNames(names, limit, used = new Set()) {
  return names.map(name => {
    const stem = String(name || 'vm').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^[^A-Za-z]+/, '') || 'vm';
    const suffix = stem.match(/-\d+$/)?.[0] || '';
    let candidate = stem.slice(0, limit).replace(/-+$/, '');
    if (stem.length > limit && suffix.length && suffix.length < limit) {
      candidate = stem.slice(0,limit - suffix.length).replace(/-+$/, '') + suffix;
    }
    for (let i = 2; used.has(candidate.toLowerCase()); i++) {
      candidate = stem.slice(0, limit - 1 - String(i).length).replace(/-+$/, '') + '-' + i;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function reviewedLabExport(plan) {
  return buildButton('Export lab', () => composeLab(plan.machines.map(machine => ({
    name:machine.name, source:{plan_id:plan.id, machine_name:machine.name}
  }))));
}

function composeLab(builds) {
  const keys = suggestedLabNames(builds.map(b => b.name?.toLowerCase()),15);
  const rows = builds.map((b, i) => '<fieldset><legend>' + esc(b.name || keys[i]) + '</legend>' +
    wf('key', 'Machine key', keys[i], 'text', 'required maxlength="15" pattern="[A-Za-z](?:[A-Za-z0-9\\-]{0,13}[A-Za-z0-9])?"') +
    (builds.length > 1 ? '<details><summary>Start after other machines</summary>' +
      builds.map((dep, j) => i === j ? '' : '<label class="check"><input type="checkbox" data-after="' + j + '">' +
        esc(dep.name || keys[j]) + '</label>').join('') + '</details>' : '') + '</fieldset>').join('');
  labStep('Export lab', wf('name', 'Lab name', builds.length === 1 ? builds[0].name : '', 'text', 'required maxlength="100"') +
    rows + '<p>The ZIP includes the setup scripts exactly as reviewed, including any values written into their source. Check the scripts before sharing. Whoever imports the ZIP supplies local media and guest credentials.</p>',
    'Download ZIP', 'Preparing ZIP…', async fields => {
      const name = fields.querySelector('[name=name]').value.trim();
      const machines = [...fields.querySelectorAll('fieldset')].map((row, i) => ({
        key:row.querySelector('[name=key]').value, ...builds[i].source,
        after:[...row.querySelectorAll('[data-after]:checked')].map(input => fields.querySelectorAll('[name=key]')[Number(input.dataset.after)].value)
      }));
      const zip = await api('simple/labs/export', {name, machines}, {}, 'blob');
      if (!labActive(fields)) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(zip);
      link.download = (name.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'lab') + '.zip';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      $('#lab-dialog').close();
    });
}

function importLab() {
  labStep('Import lab pack', '<label>Lab pack ZIP<input type="file" accept=".zip,application/zip" required></label>' +
    '<p><a href="/api/simple/labs/example" download>Download example pack</a> · <a href="/static/lab-packs.md" target="_blank" rel="noopener">Lab pack format</a></p>',
    'Inspect pack', 'Reading lab pack…', async fields => {
      const file = fields.querySelector('input').files[0];
      if (!file) throw Error('Choose a lab pack ZIP.');
      if (file.size > 2 * 1024 * 1024) throw Error('Choose a ZIP of 2 MiB or smaller.');
      const archive = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(Error('Could not read this ZIP. Choose the file again.'));
        reader.readAsDataURL(file);
      });
      if (!labActive(fields)) return;
      const pack = await api('simple/labs/import', {archive});
      if (!labActive(fields)) return;
      loadLabList('packs');
      await prepareLabSetup(pack,fields);
    });
}

function labTasks(pack, machine, reviewedTasks = []) {
  if (!machine.tasks?.length) return '<p>No setup tasks.</p>';
  const tasks = machine.tasks.map((task,i) => {
    const reviewed = reviewedTasks[i];
    const source = task.file ?
      '<details><summary>' + esc(task.file) + '</summary><pre>' + esc(pack.scripts[task.file]) + '</pre></details>' :
      esc(task.run) + ' · version ' + esc(task.version);
    const params = Object.entries({...task.with,...reviewed?.params}).map(([key, value]) => '<dt>' + esc(key) + '</dt><dd>' +
      (typeof value === 'object' && value?.prompt ? (reviewed ? 'Supplied for this run' : 'Prompt at deployment') : esc(taskValueText(value))) + '</dd>').join('');
    const name = reviewed?.name || machine.editable_tasks?.[i]?.name;
    return '<li>' + (name ? '<strong>' + esc(name) + '</strong><br>' : '') + source +
      (params ? '<dl class="lab-params">' + params + '</dl>' : '') + '</li>';
  });
  return '<details class="lab-tasks"' + (reviewedTasks.length ? ' open' : '') + '><summary>Setup tasks (' + tasks.length + ')</summary><ol>' + tasks.join('') + '</ol></details>';
}

function labSelect(name, label, choices, value) {
  return '<label>' + label + '<select name="' + name + '" required>' + choices.map(([id, text]) =>
    '<option value="' + esc(id) + '"' + (String(id) === String(value) ? ' selected' : '') + '>' + esc(text) + '</option>'
  ).join('') + '</select></label>';
}

function matchingSource(choices, hint) {
  if (!hint) return '';
  const matches = choices.filter(item => item.hint === hint);
  return matches.length === 1 ? matches[0].id : '';
}

function labAccess(machine, defaults, name) {
  const password = (name, label, required) => wf(name, label, '', 'password',
    (required ? 'required ' : '') + 'minlength="12" maxlength="128" autocomplete="new-password" placeholder="At least 12 characters"');
  const windows = machine.os === 'windows';
  const settings = machine.settings || {};
  const keyLabel = settings.key_login ? '' : ' (optional)';
  const fields = windows ? password('password', 'New Administrator password', true) :
    (settings.key_login ? '<p class="wide">Supply a workstation public key or a GitHub account for SSH access.</p>' : '') +
    wf('ssh_public_key', 'Workstation SSH public key' + keyLabel, '', 'text', 'maxlength="8192" autocomplete="off"') +
    wf('github_username', 'GitHub account for SSH keys' + keyLabel, '', 'text', 'maxlength="39" autocomplete="off"') +
    (settings.purpose === 'template' ? '' : password('linux_password', settings.password_login ? 'New guest password' : 'New guest password (optional)', settings.password_login));
  return '<div class="lab-access">' + name + buildLoginChoice(machine.os,defaults,undefined,settings.username) + fields + labPrompts(machine) + '</div>';
}

function labPrompts(machine) {
  return machine.secret_inputs.map(input => {
    const task = machine.tasks?.find(t => Object.values(t.with || {}).some(v => v?.prompt === input.key));
    const caption = task?.run === 'windows-domain-controller' ? 'Restore password (DSRM)' :
      task?.run === 'windows-domain-member' ? 'Join password for ' + task.with.join_user : input.label || input.key;
    const hint = task?.run === 'windows-domain-controller' ? '<small>Keep this separate password for directory recovery.</small>' : '';
    return '<label>' + esc(caption) + '<input type="password" data-prompt="' + esc(input.key) +
      '" autocomplete="new-password" required minlength="12" maxlength="128" placeholder="At least 12 characters">' + hint + '</label>';
  }).join('');
}

function afterLabel(machine) {
  return machine.after?.length ? 'Starts after ' + esc(machine.after.join(', ')) : 'Ready to start independently';
}

async function prepareLabSetup(pack, fields, repeat) {
  const existing = pack.machines.some(m => m.source.kind === 'existing');
  const creates = pack.machines.some(m => m.source.kind !== 'existing');
  const [options,connections,credentials,resources,features] = await Promise.all([
    creates ? api('simple/options') : {destinations:[]},
    existing ? api('manage/connections') : [], existing ? api('manage/credentials') : [], existing ? api('simple/resources') : [],
    pack.machines.some(m => m.checks?.length) ? labFeatures() : null
  ]);
  if (!labActive(fields))return;
  const local={...options,features,connections,credentials,existingGuests:resources.filter(g => g.type === 'qemu' && !g.template)};
  if (repeat) {
    local.repeat=repeat.mode;
    mapLab(pack,local,repeat.bindings,false);
  } else mapLab(pack,local);
}

function bindExistingLabTarget(row, machine, options, previous) {
  const destinations = options.existingGuests;
  const select = row.querySelector('[name=target]');
  for (const guest of destinations) {
    const id = guest.node + ':' + guest.vmid, connection = options.connections.find(c => c.id === id);
    const reason = guest.status !== 'running' ? (guest.status || 'status unavailable') :
      connection?.verified_at && connection.platform !== machine.os ? 'verified ' + connection.platform + ' guest' : '';
    const option = new Option((guest.name || 'VM') + ' · ' + guest.node + ' / ' + guest.vmid + (reason ? ' · ' + reason : ''), id);
    option.disabled = !!reason;
    select.add(option);
    if (!reason && previous && id === previous.node + ':' + previous.vmid) select.value = id;
  }
  if (![...select.options].some(o => o.value && !o.disabled)) {
    select.options[0].textContent = 'No suitable running VMs';
    const note = document.createElement('p');
    note.textContent = 'Start a compatible ' + (machine.os === 'windows' ? 'Windows' : 'Linux') + ' VM, then reopen this pack to refresh the choices.';
    select.parentElement.after(note);
  }
  const login = row.querySelector('.lab-target-login');
  select.onchange = () => {
    login.replaceChildren();
    const guest = destinations.find(g => g.node + ':' + g.vmid === select.value);
    if (!guest) return;
    const connection = options.connections.find(c => c.id === select.value);
    if (connection) {
      login.textContent = 'Use the saved ' + (connection.platform === 'windows' ? 'Windows' : 'Linux') + ' login for ' + guest.name + '.';
      return;
    }
    const choices = options.credentials.filter(c => c.platform === machine.os);
    login.innerHTML = '<p>This VM needs a guest login.</p>' + ws('credential_id','Login for this VM',[['','Enter guest credentials'],
      ...choices.map(c => [c.id,c.name + ' · ' + c.username])],choices.length === 1 ? choices[0].id : '') + '<div class="form-grid lab-new-login"></div>';
    const chooser = login.querySelector('select'), entry = login.querySelector('.lab-new-login');
    chooser.onchange = () => {
      if (chooser.value) { entry.replaceChildren(); return; }
      const windows = machine.os === 'windows';
      entry.innerHTML = wf('username','Guest username',windows ? 'Administrator' : '','text','required autocomplete="off"') +
        wf('password','Guest password','','password', (windows ? 'required ' : '') + 'autocomplete="new-password"') +
        (windows ? '<label>Issuing CA certificate (optional)<input type="file" name="ca_pem"></label>' :
          '<label>SSH private key file (optional)<input type="file" name="private_key"></label>' +
          wf('become_password','Sudo password (optional)','','password','autocomplete="new-password"'));
    };
    chooser.onchange();
  };
  select.onchange();
}

async function existingLabBinding(row, machine, options) {
  const selected = row.querySelector('[name=target]').selectedOptions[0];
  const guest = !selected?.disabled && options.existingGuests.find(g => g.node + ':' + g.vmid === selected?.value);
  if (!guest) throw Error('Choose an existing VM for ' + machine.key + '.');
  const secrets = {}, chooser = row.querySelector('[name=credential_id]');
  if (chooser?.value) secrets.credential_id = chooser.value;
  else if (chooser) {
    const credential = {platform:machine.os};
    for (const input of row.querySelectorAll('.lab-new-login [name]')) {
      if (input.type === 'file') {
        if (input.files[0]) credential[input.name] = await input.files[0].text();
      } else if (input.value) credential[input.name] = input.value;
    }
    if (!credential.password && !credential.private_key) throw Error('Supply a guest password or SSH private key for ' + machine.key + '.');
    secrets.credential = credential;
  }
  return {binding:{node:guest.node,vmid:guest.vmid},secrets};
}

function labSetupCard(pack, machine, index, options, name) {
  const source = machine.source;
  const start = '<fieldset data-machine-index="' + index + '"><legend>' + esc(machine.key);
  if (source.kind === 'existing') return start + ' · Run scripts on an existing VM</legend>' +
    '<p>' + esc(machine.os === 'windows' ? 'Windows' : 'Linux') + (source.hint ? ' · Suggested VM ' + esc(source.hint) : '') +
    ' · ' + afterLabel(machine) + '</p>' + labTasks(pack,machine) + labSelect('target','Existing VM to change',[['','Choose a VM on this server']],'') +
    '<div class="lab-target-login"></div><div class="form-grid">' + labPrompts(machine) + '</div></fieldset>';
  const settings = machine.settings || {};
  const hardware = [settings.cores && esc(settings.cores) + ' vCPU',settings.memory && esc(settings.memory / 1024) + ' GiB RAM',
    settings.disk && esc(settings.disk) + ' GiB disk'].filter(Boolean);
  const label = machine.os === 'windows' ? 'Windows' : linuxNames[machine.os];
  const hint = source.hint || {cloud:'Cloud image',iso:'Installer ISO',template:'Template'}[source.kind];
  const description = [esc(label),esc(hint),source.edition && esc(source.edition),...hardware,afterLabel(machine)].filter(Boolean);
  const machineName = wf('name','New machine name',name,'text','required maxlength="12" pattern="[A-Za-z](?:[A-Za-z0-9\\-]{0,10}[A-Za-z0-9])?"');
  return start + (settings.purpose === 'template' ? ' · Create template' : '') + '</legend>' +
    '<div class="lab-machine-summary"><p>' + description.join(' · ') + '</p>' + labCheckLabels(machine.checks,options.features) + labTasks(pack,machine) + '</div>' +
    '<div class="lab-install-slot"><fieldset class="lab-placement" aria-label="Installation settings"></fieldset></div>' +
    labAccess(machine,options.build_defaults,machineName) + labDomainDns(machine) + '</fieldset>';
}

function mapLab(pack, options, previous = Object.create(null), link = true, priorReview = {}) {
  if (!options.destinations.length && pack.machines.some(m => m.source.kind !== 'existing')) {
    throw Error('Connect a node with VM storage, ISO storage and a bridge before reviewing this lab.');
  }
  const used = new Set([...state.resources.map(g => g.name), ...jobs.filter(j => ['queued','running','waiting'].includes(j.status))
    .map(j => j.target?.name)].filter(Boolean).map(name => name.toLowerCase()));
  const names = suggestedLabNames(pack.machines.map(m => m.key),12,new Set(used));
  const cards = pack.machines.map((m,i) => labSetupCard(pack,m,i,options,previous[m.key]?.name || names[i]));
  const desktopTargets=pack.machines.filter(m=>m.os==='windows'&&m.source.kind!=='existing'&&m.settings?.purpose!=='template'&&!m.settings?.rdp);
  const desktop=desktopTargets.length?'<div class="lab-desktop-choice">'+wc('lab_desktop','Enable Remote Desktop on '+
    (desktopTargets.length===1?esc(desktopTargets[0].key):'all new Windows VMs')+' (NLA)',previous[desktopTargets[0].key]?.rdp===true)+
    '<small>Open desktops in Proxmate on domain or private networks. The console works without RDP.</small></div>':'';
  const repeat=options.repeat;
  const intro=repeat?'<p class="lab-reuse-note">'+(repeat==='clone'?'New names are suggested. ':'The original names are filled in. Resolve any conflicts before review. ')+
    'This creates fresh VMs from the saved lab. No disk contents or previous logins are copied. Check placement and isolate duplicate domains or static addresses.'+
    (pack.machines.some(m=>m.source.kind==='existing')?' Choose existing script targets again.':'')+'</p>':'';
  const fields = labStep((repeat==='clone'?'Clone ':repeat==='rebuild'?'Rebuild ':'Set up ') + pack.name,
    intro+labSharedFields(pack,priorReview.values)+labPracticeNote(pack)+'<div class="lab-mapping"><div class="lab-common"><label class="check" hidden>' +
    '<input type="checkbox" id="lab-share-install">Use the same installer and location for ' +
    (cards.length === 2 ? 'both' : 'all ' + cards.length) + ' machines</label></div>' +
    '<details class="lab-network-choice"></details>' + desktop + cards.join('') +
    labBaselineChoice(pack,!!priorReview.baseline) + '</div>', 'Review lab', 'Checking machines and local sources…', reviewLab, validate);
  labStage(2,pack.id);
  const rows = [...fields.querySelectorAll('[data-machine-index]')];
  const missing = $('#lab-missing');
  const invalid = () => [...fields.querySelectorAll('input:invalid,select:invalid,textarea:invalid')];
  function refresh() {
    const count = invalid().length;
    missing.hidden = !count;
    missing.textContent = count + (count === 1 ? ' field left' : ' fields left');
  }
  function validate() {
    const names = rows.map(row => row.querySelector('[name=name]')).filter(Boolean);
    for (const input of names) {
      const duplicate = names.some(other => other !== input && other.value.toLowerCase() === input.value.toLowerCase());
      input.setCustomValidity(duplicate ? 'Choose a different name for each machine.' :
        used.has(input.value.toLowerCase()) ? 'That name is already in use. Choose another name.' : '');
    }
    const [input] = invalid();
    if (!input) return true;
    const advanced = input.closest('details');
    if (advanced) advanced.open = true;
    input.scrollIntoView?.({block:'center'});
    input.focus();
    input.reportValidity();
    refresh();
    return false;
  }
  missing.onclick = validate;
  const installs = bindLabInstallations(fields,pack.machines,options,previous,refresh,link);
  const selectedNetwork = bindLabNetwork(fields,pack,options,installs,priorReview.network,refresh);
  rows.forEach((row,i) => {
    const machine = pack.machines[i];
    if (machine.source.kind === 'existing') bindExistingLabTarget(row,machine,options,previous[machine.key]);
    else {
      bindBuildLogin(row.querySelector('.lab-access'));
      const dns = row.querySelector('[name=dns_from]');
      if (dns && previous[machine.key] && !machine.required_dns) dns.value = previous[machine.key].dns_from || '';
    }
  });
  const promptValue = bindLabJoinPrompts(pack.machines,rows);
  fields.oninput = fields.onchange = event => {
    if (event.target.name === 'name') for (const input of fields.querySelectorAll('[name=name]')) input.setCustomValidity('');
    refresh();
  };
  refresh();

  async function reviewLab(area) {
    const bindings = Object.create(null), secrets = Object.create(null);
    const network=selectedNetwork();
    for (const [i,row] of rows.entries()) {
      const machine = pack.machines[i];
      const prompts = [...row.querySelectorAll('[data-prompt]')];
      const inputs = Object.fromEntries(prompts.map(input => [input.dataset.prompt,promptValue(input)]));
      if (machine.source.kind === 'existing') {
        const existing = await existingLabBinding(row,machine,options);
        bindings[machine.key] = existing.binding;
        secrets[machine.key] = prompts.length ? {...existing.secrets,inputs} : existing.secrets;
        continue;
      }
      bindings[machine.key] = {name:row.querySelector('[name=name]').value,...installs.values(i)};
      if(network?.mode==='dedicated')bindings[machine.key].bridge=network.bridge;
      if(network?.mode==='isolated'&&machine.os==='windows')bindings[machine.key].management_cidr=network.management+'/32';
      if (desktopTargets.includes(machine)&&area.querySelector('[name=lab_desktop]').checked) bindings[machine.key].rdp=true;
      const dns = row.querySelector('[name=dns_from]')?.value;
      if (dns) bindings[machine.key].dns_from = dns;
      const login = Object.fromEntries([...row.querySelectorAll('.lab-access [name]:not([name=name])')]
        .filter(input => !input.disabled && input.value).map(input => [input.name,input.value]));
      if (prompts.length) login.inputs = inputs;
      if (machine.settings?.key_login && !login.ssh_public_key?.trim() && !login.github_username?.trim()) {
        throw Error('Supply a workstation public key or GitHub account for ' + machine.key + '.');
      }
      secrets[machine.key] = login;
    }
    if (!labActive(area)) return;
    const values = Object.fromEntries(Array.from(area.querySelectorAll('[data-shared-input]'),el => [el.dataset.sharedInput,el.value]));
    const baseline = !!area.querySelector('[name=baseline]')?.checked;
    const review = await api('simple/labs/plan',{pack_id:pack.id,bindings,secrets,
      ...(network?{network}:{}),
      ...(baseline ? {baseline} : {}),...(Object.keys(values).length ? {values} : {})});
    if (labActive(area)) confirmLab(pack,options,bindings,review,installs.linked());
  }
}

function confirmLab(pack, options, bindings, review, link) {
  const cards = review.machines.map(machine => {
    const plan = machine.plan;
    const imported = pack.machines.find(item => item.key === machine.key);
    if (machine.mode === 'existing') {
      const target = plan.targets[0];
      return '<fieldset><legend>Run scripts on existing VM · ' + esc(target.name) + '</legend><p>VM ' + esc(target.vmid) +
        ' on ' + esc(target.node) + ' · ' + esc(target.platform) + ' · ' + esc(target.guest_host) + (target.port ? ' / port ' + esc(target.port) : '') +
        ' · ' + esc(target.credential_name) + '</p><p>' + esc(machine.key) + ' · ' + afterLabel(machine) + '</p>' +
        (plan.snapshot_before ? '<p>Take a snapshot before running scripts.</p>' : '') + labTasks(pack,imported,plan.tasks) + '</fieldset>';
    }
    const files = [...new Set((imported.tasks || []).map(t => t.file).filter(Boolean))];
    const bundled = files.length ? '<details class="lab-tasks"><summary>Bundled script source (' + files.length + ')</summary>' +
      files.map(path => '<h4>' + esc(path) + '</h4><pre>' + esc(pack.scripts[path]) + '</pre>').join('') + '</details>' : '';
    const target = plan.machines[0];
    const title = (plan.purpose === 'template' ? 'Create template' : 'Create VM') + ' · ' + esc(target.name);
    const order = (machine.after || []).map(key => esc(bindings[key]?.name || key));
    return '<fieldset><legend>' + title + '</legend><div class="lab-review-target">' +
      esc(target.node) + ' / VM ' + esc(target.vmid) + (target.name !== machine.key ? ' · ' + esc(machine.key) : '') +
      (order.length ? ' · Starts after ' + order.join(', ') : '') + '</div>' +
      buildReview(plan, imported.os === 'windows', false) + labCheckLabels(plan.checks,options.features) + bundled + '</fieldset>';
  });
  const license = pack.machines.some(m => m.os === 'windows' && m.source.kind !== 'existing') ? ' I am authorised to use the Windows media and accept its licence.' : '';
  const existing = review.machines.some(m => m.mode === 'existing');
  const created = review.machines.filter(m => m.mode !== 'existing').map(m => m.plan.machines[0]);
  const total = key => created.reduce((sum,m) => sum + m[key],0);
  const capacity = created.length > 1 ? '<p class="lab-capacity"><strong>' + created.length + ' new machines</strong> · ' +
    total('cores') + ' vCPU · ' + total('memory') / 1024 + ' GiB RAM · ' + total('disk') + ' GiB system disks</p>' : '';
  const shared = review.values ? '<p class="lab-capacity">' + Object.entries(review.values).map(([k,v]) =>
    '<strong>' + esc(k.replaceAll('_',' ')) + '</strong> ' + esc(v)).join(' · ') + '</p>' : '';
  const details = capacity + shared + labNetworkSummary(review.network,review.machines) + labPracticeNote(pack) + cards.join('') + domainLabAdvice(pack,bindings);
  const networkApproval=review.network?.addresses?wc('network_confirmed',review.network.mode==='isolated'?
    'Create this private network and reload networking on the node. I’ve arranged the route and checked outbound access.':
    'I have reserved these addresses outside DHCP and checked reachability from Proxmate.'):'';
  const windows = pack.machines.some(m => m.os === 'windows' && m.source.kind === 'iso');
  const checkpoint = review.baseline ? '<div class="lab-baseline">' + wc('baseline_confirmed','Save the clean reset point ' +
    esc(review.baseline.snapshot) + ' after all checks pass.') + '<p>Approve shutting down all VMs, ' +
    (windows ? 'ejecting and deleting only the generated Windows answer ISOs, ' : '') +
    'taking disk snapshots and starting the lab again. A failed check skips this step.</p></div>' : '';
  const fields = labStep('Review ' + review.name,'<div class="lab-review-summary">' + details + '</div>' +
    wc('confirmed','Deploy the reviewed lab in the listed order.' + license) + networkApproval + checkpoint +
    (existing ? wc('existing_confirmed','Run the listed scripts on the existing VMs identified above.') : '') +
    (review.dangerous ? wc('risk_confirmed','I reviewed and approve the scripts and sensitive settings in this lab.') : ''),
    'Deploy lab', 'Submitting reviewed lab…', async area => {
      const run = await api('simple/labs/run',{plan_id:review.id,confirmed:area.querySelector('[name=confirmed]').checked,
        ...(existing ? {existing_confirmed:area.querySelector('[name=existing_confirmed]').checked} : {}),
        ...(review.baseline ? {baseline_confirmed:area.querySelector('[name=baseline_confirmed]').checked} : {}),
        ...(networkApproval?{network_confirmed:area.querySelector('[name=network_confirmed]').checked}:{}),
        risk_confirmed:!!area.querySelector('[name=risk_confirmed]')?.checked});
      if (!labActive(area)) return;
      showLabRun(run,pack);
      await refresh();
    },labApprovals(name =>
      name === 'existing_confirmed' ? 'Confirm the changes to the listed existing VMs.' :
      name === 'network_confirmed' ? 'Check the addresses and routing, then approve the network settings.' :
      name === 'baseline_confirmed' ? 'Approve the reset point and lab restart or go back to turn it off.' :
      name === 'risk_confirmed' ? 'Review and approve the scripts and sensitive settings.' : 'Confirm the reviewed deployment before continuing.'));
  for (const input of fields.querySelectorAll('[type=checkbox]')) input.required = true;
  labStage(3);
  $('#lab-edit').onclick = () => mapLab(pack,options,bindings,link,review);
}

function renderLabsWorkspace() {
  let workspace = $('#labs-workspace');
  const selected = deploymentRoute();
  const section = selected ? 'runs' : {'#labs/blueprints':'blueprints','#labs/runs':'runs'}[location.hash] || 'packs';
  if (!workspace) {
    $('#content').innerHTML = '<div id="labs-workspace"><div class="lab-page-head">' +
      workspaceHeading('Labs','Set up machines together and choose which scripts run first.') +
      '<div class="lab-page-actions"><button id="lab-import"><span class="bi bi-upload" aria-hidden="true"></span> Import ZIP</button>' +
      '<button class="primary" id="lab-create"><span class="bi bi-plus-lg" aria-hidden="true"></span> Create lab</button></div></div>' +
      domainLabStarter() +
      '<nav class="lab-page-tabs" aria-label="Lab views"><button type="button" data-lab-list="packs"><span class="bi bi-box-seam" aria-hidden="true"></span> Saved packs</button>' +
      '<button type="button" data-lab-list="blueprints"><span class="bi bi-grid" aria-hidden="true"></span> Blueprints</button>' +
      '<button type="button" data-lab-list="runs"><span class="bi bi-clock-history" aria-hidden="true"></span> Deployments</button></nav><section class="lab-library"></section></div>';
    workspace = $('#labs-workspace');
    $('#lab-create').onclick = () => openLabDesigner();
    $('#lab-import').onclick = importLab;
    workspace.querySelector('.lab-page-tabs').onclick = event => {
      const button = event.target.closest('[data-lab-list]');
      if (!button || workspace.dataset.selected === button.dataset.labList) return;
      const kind = button.dataset.labList;
      history.pushState({},'','#labs' + (kind === 'packs' ? '' : '/' + kind));
      showLabLibrary(workspace,kind);
    };
  }
  if (section !== workspace.dataset.selected) showLabLibrary(workspace,section);
  else if (section !== 'blueprints') loadLabList(section);
  if (selected && (!$('#lab-dialog').open || $('#lab-dialog').dataset.route!==selected)) openLabRun(selected);
  return true;
}

function showLabLibrary(workspace,kind) {
  workspace.dataset.selected = kind;
  workspace.querySelector('[data-domain-lab]').hidden = kind !== 'packs';
  for (const tab of workspace.querySelectorAll('[data-lab-list]')) {
    if (tab.dataset.labList === kind) tab.setAttribute('aria-current','page'); else tab.removeAttribute('aria-current');
  }
  const packs = kind === 'packs', library = workspace.querySelector('.lab-library');
  library.classList.toggle('blueprint-library',kind === 'blueprints');
  if (kind === 'blueprints') return showBlueprints(library);
  library.setAttribute('aria-label',packs ? 'Saved lab packs' : 'Lab deployments');
  library.innerHTML = '<div class="lab-list-toolbar"><label class="lab-search"><span>Search ' + (packs ? 'packs' : 'deployments') +
    '</span><input type="search" placeholder="Search by name"></label>' +
    (packs ? '<button type="button" id="lab-export">Export saved builds</button>' :
      '<label>Status<select class="lab-status-filter"><option value="">All statuses</option>' +
      ['queued','running','waiting','succeeded','failed','interrupted','stale','blocked'].map(status => '<option value="' + status + '">' + (status === 'stale' ? 'Recheck needed' : status) + '</option>').join('') + '</select></label>') +
    '</div><div id="lab-' + kind + '" class="lab-list-results"></div>';
  if (packs) $('#lab-export').onclick = selectLabBuilds;
  const results = library.querySelector('.lab-list-results');
  library.querySelector('input').oninput = () => drawLabList(results,kind);
  const status = library.querySelector('.lab-status-filter');
  if (status) status.onchange = () => drawLabList(results,kind);
  loadLabList(kind);
}

async function loadLabList(kind) {
  const area = $('#lab-' + kind);
  if (!area) return;
  const revision = area._labRevision = (area._labRevision || 0) + 1;
  if (!area._labRecords) area.innerHTML = '<p class="lab-list-message" role="status">Loading ' + (kind === 'packs' ? 'saved packs' : 'deployments') + '…</p>';
  try {
    const records = await api('simple/labs/' + kind);
    if (!area.isConnected || area._labRevision !== revision) return;
    if (area._labRecords && JSON.stringify(area._labRecords) === JSON.stringify(records)) return;
    area._labRecords = records;
    drawLabList(area,kind);
  } catch (error) {
    if (!area.isConnected || area._labRevision !== revision) return;
    delete area._labRecords;
    area.innerHTML = '<div class="lab-list-message" role="alert"><strong>Could not load ' +
      (kind === 'packs' ? 'saved packs' : 'deployments') + '</strong><p>' + esc(error.message) + '</p><button type="button">Retry</button></div>';
    area.querySelector('button').onclick = () => loadLabList(kind);
  }
}

function drawLabList(area,kind) {
  if (!area._labRecords) return;
  const packs = kind === 'packs', library = area.parentElement;
  const query = (library.querySelector('[type=search]')?.value || '').trim().toLowerCase();
  const status = library.querySelector('.lab-status-filter')?.value;
  library.querySelector('.lab-search').hidden = !area._labRecords.length;
  library.querySelector('.lab-list-toolbar').hidden = !packs && !area._labRecords.length;
  const rows = area._labRecords.filter(r => r.name.toLowerCase().includes(query) && (!status || labStatus(r).status === status));
  if (!rows.length) {
    const filtered = !!area._labRecords.length;
    const heading = filtered ? 'No matches' : packs ? 'No saved lab packs yet' : 'No deployments yet';
    const detail = filtered ? 'Try a different name or clear your filters.' : packs ?
      'Create your first lab or import a pack to define the machines and steps.' : 'Deploy a reviewed pack to follow each machine and its job log here.';
    const mark = filtered ? '<span aria-hidden="true" class="lab-empty-mark bi bi-search"></span>' :
      workspaceArtwork('empty-' + kind,'lab-illustration');
    area.innerHTML = '<div class="lab-list-empty">' + mark + '<h2>' + heading + '</h2><p>' + detail + '</p>' +
      (filtered ? '<button type="button">Clear filters</button>' : packs ? '<a href="#labs/blueprints">Browse blueprints</a><a href="/api/simple/labs/example" download>Download example pack</a>' :
        '<button type="button">Browse saved packs</button>') + '</div>';
    if (filtered) area.querySelector('button').onclick = () => {
      library.querySelector('input').value = '';
      if (status) library.querySelector('select').value = '';
      drawLabList(area,kind);
      library.querySelector('input').focus();
    };
    else if (!packs) area.querySelector('button').onclick = () => $('#labs-workspace [data-lab-list=packs]').click();
    return;
  }
  area.innerHTML = '<table class="lab-records"><thead><tr><th scope="col">' + (packs ? 'Lab pack' : 'Deployment') +
    '</th><th scope="col">' + (packs ? 'Machines' : 'Status') + '</th><th scope="col">' + (packs ? 'Saved' : 'Started') +
    '</th><th scope="col">Actions</th></tr></thead><tbody>' + rows.map((r,i) =>
      '<tr data-record="' + i + '"><th scope="row">' + (packs?packStar(r):'') + esc(r.name) + (packs?'':labTimerNotice(r)) + '</th><td>' +
      (packs ? esc(r.machine_count) + (r.machine_count === 1 ? ' machine' : ' machines') :
        r.removed?.length&&!r.retired_at?'<span class="pill">Partly removed</span>':'<span class="pill ' + esc(labStatus(r).status) + '">' + esc(labStatus(r).label) + '</span>') +
      '</td><td>' + esc(new Date(r.created * 1000).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'})) +
      '</td><td><div class="lab-row-actions">' + (packs ? '<button type="button" data-pack-action="setup">Set up lab</button>' +
      '<button type="button" data-pack-action="edit">Edit a copy</button><a href="/api/simple/labs/packs/' + encodeURIComponent(r.id) + '/export" download>Download ZIP</a>' :
      '<button type="button" data-pack-action="run">View deployment</button>') + '</div></td></tr>').join('') + '</tbody></table>';
  area.onclick = event => {
    const button = event.target.closest('[data-pack-action]');
    if (!button) return;
    const record = rows[Number(button.closest('tr').dataset.record)];
    if (button.dataset.packAction === 'edit') openLabDesigner(record.id);
    else if (button.dataset.packAction === 'setup') openSavedPack(record.id);
    else {
      history.pushState({},'','#labs/runs/'+encodeURIComponent(record.id));
      openLabRun(record.id);
    }
  };
}

async function openSavedPack(id,saved) {
  const fields = labStep('Set up lab', '<p>Loading the pack and destination options…</p>', 'Retry', '', () => openSavedPack(id));
  setButtonBusy($('#lab-next'),true);
  try {
    const pack = saved?.machines ? saved : await api('simple/labs/packs/' + encodeURIComponent(id));
    if (labActive(fields)) await prepareLabSetup(pack,fields);
  } catch (error) {
    if (labActive(fields)) {
      setButtonBusy($('#lab-next'),false);
      $('#lab-error').textContent = error.message;
    }
  }
}

async function openLabRun(id) {
  if (deploymentRoute()===id) $('#lab-dialog').dataset.route=id;
  const fields = labStep('Lab deployment', '<p>Loading progress…</p>', 'Retry', '', () => openLabRun(id));
  setButtonBusy($('#lab-next'),true);
  try {
    const run = await api('simple/labs/runs/' + encodeURIComponent(id));
    if (labActive(fields)) showLabRun(run);
  } catch (error) {
    if (labActive(fields)) {
      setButtonBusy($('#lab-next'),false);
      $('#lab-error').textContent = error.message;
    }
  }
}

function showLabRun(run,pack) {
  if (run.workspace && view==='labs' && deploymentRoute()!==run.id) {
    history.pushState({},'','#labs/runs/'+encodeURIComponent(run.id));
    $('#lab-dialog').dataset.route=run.id;
  }
  const fields = labStep(run.name + (run.workspace?'':' deployment'),
    '<div id="lab-run"><div class="lab-progress" role="status"></div>' +
    '<div class="lab-recovery"></div><section class="lab-destinations" aria-label="Live machines"></section>' +
    '<div class="lab-power"></div><section class="lab-experience"></section>' +
    '<div class="lab-tools"></div><section class="lab-readiness"></section>' +
    '<div class="lab-deployed-network"></div><div class="lab-followup"></div><details class="lab-history"><summary>Build logs &amp; machine details</summary>' +
    '<div class="lab-roles"></div>' +
    '<div class="lab-check"><div><h3>Machine details</h3><p>Check identities and preview cleanup.</p></div>' +
    '<button type="button" id="lab-check-machines">Check machines</button></div>' +
    '<div class="lab-check-status" role="status"></div></details></div>',
    'Refresh status', '', () => updateLabRun($('#lab-run'),true));
  const panel = fields.querySelector('#lab-run');
  panel.querySelector('.lab-history').open=!run.workspace||run.status!=='succeeded';
  panel.dataset.id = run.id;
  const check = panel.querySelector('#lab-check-machines');
  check.onclick = () => withBusyButton(check, () => inspectLabMachines(panel));
  drawLabRun(panel,run);
  const advice = source => {
    if (labActive(panel) && !panel._run.removed?.length && source.id === run.pack_id) {
      const targets = Object.fromEntries(run.machines.map(m => [m.key,m]));
      panel.querySelector('.lab-followup').innerHTML = domainLabAdvice(source,targets,true);
    }
  };
  if (run.removed?.length || run.retired_at) return;
  if (pack) advice(pack);
  else if (run.pack_id) api('simple/labs/packs/' + encodeURIComponent(run.pack_id)).then(advice).catch(() => {
    // Historic deployments can outlive the local definition. Progress is independent of it.
  });
}

async function inspectLabMachines(panel) {
  const run = panel._run;
  const status = panel.querySelector('.lab-check-status');
  drawLabRoles(panel, run, null);
  status.textContent = 'Checking VM identities on the selected server…';
  try {
    const check = await api('simple/labs/runs/' + encodeURIComponent(run.id) + '/inspect', {});
    if (!labActive(panel) || run !== panel._run) return;
    if (check.id !== run.id || check.server_id !== serverInfo.id) throw Error('Server or deployment changed. Reopen this deployment.');
    const review = check.machines.filter(m => m.cleanup === 'review').length;
    status.innerHTML = '<strong>Cleanup preview · ' + review + ' for manual review</strong><span>Checked ' +
      esc(new Date(check.checked_at * 1000).toLocaleString()) + '</span>' +
      '<p>Read only. No machines or credentials will be removed. Check backups and dependencies before any manual cleanup.</p>';
    drawLabRoles(panel, run, check);
  } catch (error) {
    if (labActive(panel) && run === panel._run) status.textContent = error.message;
  }
}

function labMachineCheck(machine, originalName, run, jobId) {
  if (!machine) return '';
  const problems = {changed:'Identity changed or reviewed configuration differs', moved:'VM moved to another node',
    missing:'VM ID absent from inventory', unrecorded:'No matching creation or review record', unavailable:'Could not verify the VM identity'};
  if (machine.identity !== 'matched') {
    return '<div class="lab-evidence uncertain"><strong>' + (problems[machine.identity] || 'Identity unavailable') +
      '</strong><span>Keep for inspection</span></div>';
  }
  const reasons = {existing:'Keep existing VM', template:'Keep template', busy:'Active job · keep',
    running:'Running VM · keep', protected:'Protected, renamed or locked · keep', review:'Manual review'};
  const verified = machine.verified_at ? 'Last verified ' + new Date(machine.verified_at*1000).toLocaleString() : 'No current login verification';
  const renamed = machine.current_name && machine.current_name !== originalName ?
    '<div>Current name · ' + esc(machine.current_name) + '</div>' : '';
  const consoleLink = machine.console_url ?
    (machine.power === 'running' ? vmConsoleLink({run_id:run.id,job_id:jobId},run.server_id).outerHTML + ' · ' : '') +
    '<a target="_blank" rel="noopener noreferrer" href="' + esc(machine.console_url) + '">Proxmox console ↗</a>' : '';
  return '<div class="lab-evidence"><strong>Identity matched · ' + esc(machine.power) + '</strong><span>' +
    (reasons[machine.cleanup] || 'Keep for inspection') + '</span>' + renamed + '<div>' + esc(verified) +
    (machine.credential_use === 'shared' ? ' · Shared login retained' : '') + '</div>' + consoleLink + '</div>';
}

function drawLabRun(panel, run, refreshLive=false) {
  const revision = JSON.stringify(run);
  if (panel._revision === revision) {
    if (refreshLive) return loadLabDestinations(panel,panel._run);
    return;
  }
  if (panel._run && panel.querySelector('.lab-check-status').textContent) {
    panel.querySelector('.lab-check-status').textContent = 'Job status changed. Check machines again for a current preview.';
  }
  panel._run = run;
  panel._revision = revision;
  const state = labStatus(run);
  panel.dataset.status = state.status;
  drawLabReadiness(panel,run);
  drawLabExperience(panel,run);
  drawLabPower(panel,run);
  drawLabTools(panel,run);
  drawDeploymentNetwork(panel,run);
  drawLabRecovery(panel,run);
  const completed = run.machines.filter(m => m.status === 'succeeded').length;
  const total = run.machines.length;
  if(run.removed?.length)panel.querySelector('.lab-followup').replaceChildren();
  const removed=run.removed?.length||0;
  const outcome=run.retired_at?
    (removed?'<strong>'+removed+(removed===1?' VM removed':' VMs removed')+'</strong>':''):
    '<progress aria-label="Successful machines" value="' + completed + '" max="' + total + '"></progress>' +
    '<strong>' + completed + ' of ' + total + ' succeeded</strong>';
  panel.querySelector('.lab-progress').innerHTML = '<span class="pill ' + esc(state.status) + '">' + esc(state.label) +
    '</span>'+outcome+
    (['queued','running','waiting'].includes(state.status) ? '<small>Updates automatically</small>' : '');
  drawLabRoles(panel, run, null);
  return loadLabDestinations(panel,run);
}

function drawLabRoles(panel, run, check) {
  const results = new Map(check?.machines.map(m => [m.key,m]));
  panel.querySelector('.lab-roles').innerHTML = run.machines.map(machine => {
    const removed=run.removed?.includes(machine.key);
    const watch = run.server_id === serverInfo.id && machine.job_id && machine.mode === 'create' &&
      ['queued','running','waiting'].includes(machine.status);
    const pending = machine.status === 'blocked' ? 'Prerequisite did not succeed' :
      machine.status === 'pending' ? 'Waiting for prerequisites' : '';
    return '<section class="lab-role"><div class="lab-job"><div><h3>' + esc(machine.name) + '</h3><small>' + (machine.name === machine.key ? '' : esc(machine.key) + ' · ') +
      esc(machine.node) + ' / VM ' + esc(machine.vmid) + (machine.after.length ? ' · After ' + esc(machine.after.join(', ')) : '') +
      (machine.mode === 'existing' ? ' · Scripts on existing VM' : removed?' · Removed by Proxmate':machine.owned ? ' · Creation recorded' : ' · New build') +
      '</small>' + (pending ? '<p>' + pending + '</p>' : '') + '</div><span class="pill ' + (removed?'':esc(machine.status)) + '">' +
      (removed?'Removed':esc(machine.status)) + '</span>' + (machine.job_id ? '<button type="button" data-log="' + esc(machine.job_id) +
        '" aria-label="View log for ' + esc(machine.key) + '">View log</button>' : '') +
      (machine.last_attempt?'<button type="button" data-log="'+esc(machine.last_attempt)+'">Latest attempt</button>':'') + '</div>' +
      (machine.previous_jobs||[]).map(id=>'<button type="button" data-log="'+esc(id)+'">Earlier log</button>').join('')+
      (watch && !results.get(machine.key)?.console_url ? vmConsoleLink({job_id:machine.job_id},run.server_id,true).outerHTML : '') +
      (removed?'':labMachineCheck(results.get(machine.key), machine.name, run, machine.job_id)) + '</section>';
  }).join('');
}

async function updateLabRun(panel,refreshLive=false) {
  if (!panel || panel.dataset.loading) return;
  panel.dataset.loading = 'true';
  try {
    const run = await api('simple/labs/runs/' + encodeURIComponent(panel.dataset.id));
    if (labActive(panel)) {
      await drawLabRun(panel,run,refreshLive);
      $('#lab-error').textContent = '';
    }
  } catch (error) { if (labActive(panel)) $('#lab-error').textContent = error.message; }
  finally { delete panel.dataset.loading; }
}
