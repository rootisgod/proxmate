/* A shortcut to an ordinary create-only lab. All extra steps use the shared picker. */
function isDomainChange(id) {
  return id === 'windows-domain-controller' || id === 'windows-domain-member';
}

function labDomainDns(machine) {
  if (!machine.dns_sources?.length) return '';
  const choices = machine.dns_sources.map(key => [key,'Use ' + key + ' for DNS']);
  return '<div class="lab-member-dns">' +
    ws('dns_from','Member DNS',[['','Keep network DNS'],...choices],'') +
    '<small>Choose the controller if your network can’t resolve the new domain. This replaces IPv4 DNS on the member’s single active adapter. Reserve the controller’s address.</small></div>';
}

function domainLabAdvice(pack,targets,submitted = false) {
  const notes = [];
  for (const machine of pack.machines) {
    const name = esc(targets[machine.key]?.name || machine.key);
    if (!submitted && machine.tasks?.some(t => t.run === 'windows-domain-controller')) {
      notes.push('Keep the IP address of <strong>' + name + '</strong> stable.');
    }
    if (machine.tasks?.some(t => t.run === 'windows-domain-member')) {
      const dns = targets[machine.key]?.dns_from;
      const source = dns ? 'Use the verified IPv4 address of <strong>' + esc(targets[dns]?.name || dns) + '</strong> for DNS.' :
        'The network must already resolve the domain.';
      notes.push('<strong>' + name + '</strong> · ' + source + ' The join account must be ready before the automatic join.');
    }
    if (machine.editable_tasks?.some(t => t.example_id === 'example-win-join')) {
      notes.push('After setup, point <strong>' + name + '</strong> at the controller for DNS. Run <code>Join-LabDomain.ps1</code> as administrator on the member to finish the join.');
    }
  }
  return !notes.length ? '' : '<div role="note" class="lab-domain-note">' + notes.join(' ') +
    ' <a href="/help#domain-lab" target="_blank" rel="noopener">Domain setup guide</a></div>';
}

function domainLabStarter() {
  return '<button type="button" class="domain-starter" data-domain-lab>' +
    '<img src="/static/domain-lab.svg" width="104" height="52" alt="">' +
    '<span><strong>Windows domain lab</strong><small>Start with a domain controller, a member server and editable Ansible steps.</small></span>' +
    '<span class="bi bi-arrow-right" aria-hidden="true"></span></button>';
}

document.addEventListener('click',event => {
  if (event.target.closest('[data-domain-lab]')) openDomainLab();
});

async function openDomainLab() {
  const loading = labStep('Windows domain lab','<p role="status">Loading Windows scripts…</p>','Retry','',openDomainLab);
  setButtonBusy($('#lab-next'),true);
  try {
    const catalog = await api('manage/tasks');
    if (!labActive(loading)) return;
    const task = id => {
      const item = catalog.find(t => t.id === id);
      if (!item) throw Error('The domain lab scripts are unavailable. Refresh the dashboard or start with Create lab.');
      return item;
    };
    designDomainLab(catalog,task('windows-domain-controller'),task('example-win-join'),task('windows-domain-member'));
  } catch (error) {
    if (!labActive(loading)) return;
    setButtonBusy($('#lab-next'),false);
    $('#lab-error').textContent = error.message;
  }
}

function designDomainLab(catalog,controller,helper,join) {
  const machine = (id,label,name,description) =>
    '<section class="domain-machine" data-domain-machine="' + id + '">' +
    '<div class="domain-machine-head"><div><h3>' + label + '</h3><p>' + description + '</p></div>' +
    wf(id,label + ' name',name,'text','required maxlength="12" spellcheck="false" pattern="[A-Za-z](?:[A-Za-z0-9\\-]{0,10}[A-Za-z0-9])?"') + '</div>' +
    (id === 'member' ? '<div class="domain-join">' +
      ws('join_mode','Domain join',[['desktop','Finish on the member'],['automatic','Join automatically']],'desktop') +
      '<label hidden>' + esc(join.parameters.join_user) + paramControl(join.input_types.join_user,'','name="join_user" disabled') + '</label>' +
      '<p id="join-explanation"></p></div>' : '') +
    '<div class="domain-extras" data-extra-steps></div></section>';
  const fields = labDesignStep('Windows domain lab',
    '<div class="domain-design"><div class="domain-names">' +
    wf('lab_name','Lab name','Windows domain lab','text','required maxlength="100"') +
    '<label>New domain name' + paramControl(controller.input_types.domain_name,'lab.example.test','name="domain_name"') + '</label></div>' +
    '<div class="domain-order">' +
    machine('controller','Domain controller','dc01','Creates a new forest with Active Directory and DNS.') +
    machine('member','Member server','member01','Starts after the controller and its scripts succeed.') +
    '</div><div class="domain-options"><button type="button" id="domain-advanced">Edit machines &amp; step order</button>' +
    '<a href="/help#domain-lab" target="_blank" rel="noopener">Setup guide <span class="bi bi-box-arrow-up-right" aria-hidden="true"></span></a></div></div>',
    'Save lab',draft,validate);
  const field = name => fields.querySelector('[name="' + name + '"]');
  const domain = field('domain_name'), account = field('join_user'), mode = field('join_mode');
  const automatic = () => mode.value === 'automatic';
  function extraSteps(role) {
    const section = fields.querySelector('[data-domain-machine="' + role + '"]');
    return mountScriptSequence(section.querySelector('[data-extra-steps]'),{
      catalog, authorPlatform:'windows', compatible:t => ![controller,helper,join].includes(t),
      catalogView:'list', collapsed:true, portable:true, limit:49
    });
  }
  const dcSteps = extraSteps('controller'), memberSteps = extraSteps('member');
  function refreshJoin() {
    account.disabled = account.parentElement.hidden = !automatic();
    fields.querySelector('#join-explanation').textContent = automatic()
      ? 'Supply a domain account with join rights. Enter its password and choose member DNS at setup. Extra scripts run after the join and restart.'
      : 'Extra scripts run before the join. When DNS is ready, run Join-LabDomain.ps1 as administrator from the member’s desktop and enter a join account.';
  }
  mode.onchange = refreshJoin;
  refreshJoin();
  function draft() {
    const dc = field('controller').value, member = field('member').value, dns = domain.value;
    const create = (key,after,task,steps) => ({key,os:'windows',source:{kind:'iso'},after,tasks:[task,...steps.values()]});
    return {name:field('lab_name').value.trim(),machines:[
      create(dc,[],{id:controller.id,params:{domain_name:dns}},dcSteps),
      create(member,[dc],automatic() ? {id:join.id,params:{domain_name:dns,join_user:account.value}} :
        {id:helper.id,params:{domain:dns}},memberSteps)
    ]};
  }
  function validate() {
    const member = field('member');
    member.setCustomValidity(member.value.toLowerCase() === field('controller').value.toLowerCase()
      ? 'Give the member a different name from the controller.' : '');
    domain.setCustomValidity(!automatic() && domain.value.length > 128 ? 'Use up to 128 characters for the desktop script.' : '');
    const invalid = fields.querySelector('input:invalid,select:invalid,textarea:invalid');
    if (!invalid) return true;
    invalid.reportValidity();
    return false;
  }
  fields.oninput = () => {
    field('member').setCustomValidity('');
    domain.setCustomValidity('');
  };
  const advanced = fields.querySelector('#domain-advanced');
  advanced.onclick = async () => {
    if (!validate() || $('#lab-next').disabled) return;
    const starter = draft();
    fields.inert = true;
    $('#lab-next').disabled = $('#lab-setup').disabled = true;
    $('#lab-status').textContent = 'Loading machine settings…';
    try {
      const [options,recipes] = await Promise.all([api('simple/options').catch(() => null),api('simple/recipes')]);
      if (labActive(fields)) designLab(catalog,options,recipes,{starter});
    } catch (error) {
      if (!labActive(fields)) return;
      fields.inert = false;
      $('#lab-next').disabled = $('#lab-setup').disabled = false;
      $('#lab-status').textContent = '';
      $('#lab-error').textContent = error.message;
    }
  };
  domain.focus();
  domain.select();
}
