/* Only placement and installer fields can be shared. Names, logins and task
   prompts live on the individual machine, outside this control. */
function labInstallationValues(host) {
  const values = Object.fromEntries([...host.querySelectorAll('[name]')]
    .map(control => [control.name,control.type === 'checkbox' ? control.checked : control.value]));
  const edition = host.querySelector('[name=edition]');
  if (edition) values.edition_identity = edition.dataset.identity;
  return values;
}

function bindLabInstallations(fields, machines, options, previous, refresh, link) {
  const rows = [...fields.querySelectorAll('[data-machine-index]')];
  const hosts = rows.map(row => row.querySelector('.lab-placement'));
  const first = machines[0];
  const shareable = machines.length > 1 && first.source.kind === 'iso' && machines.every(m =>
    m.os === first.os && m.source.kind === 'iso' && m.source.hint === first.source.hint && m.source.edition === first.source.edition);
  const shared = fields.querySelector('#lab-share-install');
  shared.parentElement.hidden = !shareable;
  shared.checked = shareable && link;
  const needsDesktop = m => m.tasks?.some(t => t.run === 'windows-domain-controller') ||
    m.editable_tasks?.some(t => t.example_id === 'example-win-join');
  const pending = new Map();
  function inspect(node,source) {
    const key = JSON.stringify([node,source]);
    if (!pending.has(key)) pending.set(key,api('simple/editions',{node,source}).finally(() => pending.delete(key)));
    return pending.get(key);
  }
  function draw() {
    const linked = shared.checked;
    if (shareable) {
      const target = linked ? fields.querySelector('.lab-common') : rows[0].querySelector('.lab-install-slot');
      target.append(hosts[0]);
    }
    hosts.forEach((host,i) => {
      if (!host) return;
      host.hidden = host.disabled = linked && i > 0;
      if (host.hidden) return;
      const machine = machines[i];
      const desktop = (linked ? machines : [machine]).some(needsDesktop);
      if (host.childElementCount && host.dataset.desktop === String(desktop)) return;
      const saved = host.childElementCount ? labInstallationValues(host) :
        previous[machine.key] || (shareable && i ? labInstallationValues(hosts[0]) : {});
      host.dataset.desktop = String(desktop);
      labPlacement(host,machine,options,saved,desktop,inspect,refresh);
    });
    refresh();
  }
  shared.onchange = draw;
  draw();
  return {linked:() => shared.checked,values:i => labInstallationValues(hosts[shared.checked ? 0 : i])};
}

function labPlacement(host,machine,options,saved,desktop,inspect,refresh) {
  const source = machine.source, windows = machine.os === 'windows';
  const nodes = options.destinations.map(d => [d.node,d.node]);
  const pairs = values => values.map(value => [value,value]);
  host.innerHTML = '<div class="lab-media form-grid"></div>' +
    '<details class="lab-location"><summary>Location' + (windows && source.kind === 'iso' ? ' &amp; guest tools' : '') +
    '<small></small></summary><div class="form-grid">' + labSelect('node','Proxmox node',nodes,saved.node || nodes[0][0]) +
    '<div class="lab-destination"></div></div></details>';
  const location = host.querySelector('.lab-location'), media = host.querySelector('.lab-media');
  const control = name => host.querySelector('[name="' + name + '"]');
  function summary() {
    location.querySelector('small').textContent = ['node','storage','bridge','management_cidr']
      .map(name => !control(name)?.disabled && control(name)?.value).filter(Boolean).join(' · ');
  }
  function place(initial) {
    const node = control('node').value;
    const dest = options.destinations.find(d => d.node === node);
    host.querySelector('.lab-destination').innerHTML =
      labSelect('storage','VM disk storage',pairs(dest.storage_choices),initial.storage || dest.storage) +
      labSelect('iso_storage','Setup media storage',pairs(dest.iso_storages),initial.iso_storage || dest.iso_storage) +
      labSelect('bridge','Network bridge',pairs(dest.bridges),initial.bridge || dest.bridge) +
      (windows ? wf('management_cidr','Allow WinRM from (CIDR)',initial.management_cidr ?? dest.management_cidr,'text','required') : '') +
      (windows && source.kind === 'iso' ? labSelect('agent_iso','Guest tools ISO',dest.driver_isos.length ?
        pairs(dest.driver_isos) : [['','VirtIO guest tools required']],initial.agent_iso || dest.agent_iso) : '');
    if (windows && source.kind === 'iso' && !dest.driver_isos.length) {
      host.querySelector('.lab-destination').insertAdjacentHTML('beforeend',
        '<p class="wide">This node needs a VirtIO guest tools ISO. Choose another node or <a href="/#media" target="_blank" rel="noopener">check the ISO library</a>, then reopen this lab.</p>');
    }
    if (windows) control('bridge').onchange = () => {
      control('management_cidr').value = dest.bridge_subnets?.[control('bridge').value] || '';
    };
    if (location.querySelector(':invalid')) location.open = true;
    summary();
    if (source.kind === 'cloud') return;
    if (source.kind === 'template') {
      const templates = windows ? windowsTemplates() : options[machine.os + '_templates'] || [];
      const choices = templates.filter(t => t.node === node).map(t => ({id:t.vmid,hint:t.name,label:t.name + ' · VM ' + t.vmid}));
      media.innerHTML = labSelect('template_id','Local template',[['',choices.length ? 'Choose a template' : 'No suitable templates on this node'],
        ...choices.map(t => [t.id,t.label])],initial.template_id || matchingSource(choices,source.hint)) +
        (windows ? '<label class="check wide"><input type="checkbox" name="generalized" required>I verified that this Windows template was generalized with Sysprep and has the QEMU Guest Agent.</label>' : '');
      return;
    }
    const isos = windows ? windowsMedia(dest,options.local_isos).filter(iso => !dest.driver_isos.includes(iso.id)) :
      dest[machine.os + '_isos'] || [];
    const choices = isos.map(iso => ({id:iso.id,hint:iso.label.replace(/ \(ISO library\)$/, ''),
      label:iso.id.startsWith('library:') ? iso.label : iso.label + ' · ' + iso.id.split(':')[0]}));
    const candidates = windows ? isos.filter(serverInstaller) : isos;
    const onNode = candidates.filter(iso => !iso.id.startsWith('library:'));
    const suggested = source.hint ? matchingSource(choices,source.hint) :
      onNode.length === 1 ? onNode[0].id : candidates.length === 1 ? candidates[0].id : '';
    const selected = initial.source || suggested;
    const filter = candidates.length && candidates.length < isos.length;
    const servers = new Set(candidates.map(item => item.id));
    const browse = !filter || (selected && !servers.has(selected));
    const visible = all => choices.filter(item => all || servers.has(item.id)).map(item => [item.id,item.label]);
    const placeholder = ['',choices.length ? 'Choose an ISO' : 'No suitable ISOs on this node'];
    media.innerHTML = labSelect('source',windows ? 'Windows Server ISO' : 'Installer ISO',
      [placeholder,...visible(browse)],selected) + (windows ? '<div class="lab-editions"></div>' : '') +
      (filter ? '<label class="check wide"><input type="checkbox" data-browse-media' + (browse ? ' checked' : '') +
        '>Browse all media (' + choices.length + ')</label>' : '');
    if (!choices.length) {
      location.open = true;
      media.insertAdjacentHTML('beforeend','<p class="wide">Try another node or <a href="/#media" target="_blank" rel="noopener">check the ISO library</a>, then reopen this lab.</p>');
    }
    if (windows) {
      const select = control('source'), holder = media.querySelector('.lab-editions');
      async function editions(previous) {
        const field = document.createElement('div'), iso = select.value;
        holder.replaceChildren(field);
        const edition = (choices,value) => { field.innerHTML = labSelect('edition','Windows edition',choices,value); };
        edition([['',iso ? 'Reading editions…' : 'Choose an ISO first']],'');
        refresh();
        if (!iso) return;
        try {
          const result = await inspect(node,iso);
          if (!labActive(field)) return;
          const available = result.editions.filter(e => (!source.edition || e.label === source.edition) && (!desktop || e.desktop !== false));
          const preferred = source.edition && available.length !== 1 ? null : preferredWindowsEdition(available);
          const selected = previous?.edition ? (previous.edition_identity === result.identity ? previous.edition : '') : preferred?.index;
          edition([['',available.length ? 'Choose an edition' : desktop ? 'Desktop Experience required' : 'Required edition unavailable'],
            ...available.map(e => [e.index,e.label])],selected);
          field.querySelector('select').dataset.identity = result.identity;
          if (!available.length || previous?.edition && previous.edition_identity !== result.identity) {
            const note = document.createElement('p');
            note.setAttribute('role','alert');
            note.textContent = available.length ? 'The ISO changed. Check the edition again.' :
              'Choose an ISO with ' + (source.edition || (desktop ? 'Desktop Experience' : 'Windows Server')) + '.';
            field.append(note);
          }
        } catch (error) {
          if (!labActive(field)) return;
          edition([['','Edition check failed']],'');
          const message = document.createElement('p');
          message.setAttribute('role','alert');
          message.textContent = error.message;
          field.append(message,buildButton('Retry edition check',() => editions(previous)));
        }
        refresh();
      }
      const toggle = media.querySelector('[data-browse-media]');
      if (toggle) toggle.onchange = () => {
        const current = select.value;
        select.replaceChildren(...[placeholder,...visible(toggle.checked)].map(([id,label]) => new Option(label,id,false,id === current)));
        if (select.value !== current) editions();
      };
      select.onchange = () => editions();
      editions(initial);
    }
  }
  location.oninput = location.onchange = summary;
  control('node').onchange = () => place({});
  place(saved);
}
