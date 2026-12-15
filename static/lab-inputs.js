/* Shared prompts and verified predecessor outputs live only in the portable lab editor. */
let labFeatureRequest;
function labFeatures() {
  return labFeatureRequest ||= api('simple/labs/features').catch(error => {
    labFeatureRequest = null;
    throw error;
  });
}

function taskValueText(value) {
  if (value?.shared) return value.default + ' · ask once as ' + value.shared;
  if (value?.from) return value.from + ' · ' + (value.field === 'ipv4' ? 'verified IPv4' : 'hostname');
  return String(value ?? '');
}

function labInputControl(item, key, caption, value, attrs) {
  const spec = scriptInputValue(item.input_types,key), kind = spec?.type || 'text';
  if (!['text','choice','dns_domain','company'].includes(kind)) return '';
  const linkable = kind === 'text' && (item.lab_linkable || (item.kind === 'ansible' && !item.builtin));
  const fixed = value?.shared ? value.default : value?.from ? scriptInputValue(item.defaults,key) : value;
  const mode = value?.from ? value.field + ':' + value.from : value?.shared ? 'shared' : 'fixed';
  const proposed = value?.shared || (kind === 'dns_domain' ? 'domain' : key);
  return '<div class="lab-input" data-linkable="' + !!linkable + '">' +
    '<div><span>' + esc(caption) + '</span><select aria-label="Source for ' + esc(caption) + '" data-lab-mode data-current="' +
    esc(mode) + '"></select></div><div data-lab-fixed>' +
    paramControl(spec,fixed,attrs + ' aria-label="' + esc(caption) + '"') + '</div>' +
    '<details data-lab-key hidden><summary>Shared as <span></span></summary><label>Shared name<input type="text" maxlength="40" pattern="[a-z][a-z0-9_]{0,39}" required ' +
    'title="Start with a lowercase letter. Use lowercase letters, numbers and underscores." value="' + esc(proposed) + '"></label><small>Use the same name for inputs that share a value.</small></details>' +
    '<small data-lab-help hidden></small></div>';
}

function setLabMode(box) {
  const mode = box.querySelector('[data-lab-mode]');
  const fixed = box.querySelector('[data-lab-fixed]'), name = box.querySelector('[data-lab-key]'), hint = box.querySelector('[data-lab-help]');
  const shared = mode.value === 'shared', linked = mode.value.includes(':');
  fixed.hidden = fixed.firstElementChild.disabled = linked;
  name.hidden = name.querySelector('input').disabled = !shared;
  const key = name.querySelector('input');
  key.oninput = () => { name.querySelector('summary span').textContent = key.value || '…'; };
  key.oninput();
  hint.hidden = !linked;
  hint.textContent =
    'Filled in when this script runs, after verifying the source VM.';
  mode.setCustomValidity(mode.selectedOptions[0]?.disabled ? 'Restore the dependency under Settings & order or choose another value.' : '');
}

function refreshLabSources(host, sources) {
  for (const mode of host.querySelectorAll('[data-lab-mode]')) {
    const box = mode.closest('.lab-input');
    const current = mode.value || mode.dataset.current;
    const uid = mode.selectedOptions[0]?.dataset.uid;
    const [kind,oldName] = current.split(':');
    mode.replaceChildren(new Option('Fixed value','fixed'),new Option('Ask once at setup','shared'));
    let selected = current;
    if (box.dataset.linkable === 'true') {
      for (const source of sources) {
        for (const [field,label] of [['ipv4','IPv4'],['hostname','hostname']]) {
          const option = new Option(source.name + ' · ' + label,field + ':' + source.name);
          option.dataset.uid = source.uid;
          if (uid === String(source.uid) && field === kind) selected = option.value;
          mode.add(option);
        }
      }
    }
    if (oldName && !Array.from(mode.options).some(o => o.value === selected)) {
      const missing = new Option('Unavailable · ' + oldName,current);
      missing.disabled = true;
      if (uid) missing.dataset.uid = uid;
      mode.add(missing);
    }
    mode.value = selected;
    mode.onchange = () => setLabMode(box);
    setLabMode(box);
  }
}

function labInputValue(el) {
  const box = el.closest('.lab-input');
  if (!box) return paramValue(el);
  const [mode,from] = box.querySelector('[data-lab-mode]').value.split(':');
  if (mode === 'shared') return {shared:box.querySelector('[data-lab-key] input').value,default:paramValue(el)};
  return from ? {from,field:mode} : paramValue(el);
}

function syncLabDefaults(event) {
  const field = event.target.closest('[data-task-input]');
  const parent = field?.closest('.lab-input');
  if (!parent || parent.querySelector('[data-lab-mode]').value !== 'shared') return;
  const key = parent.querySelector('[data-lab-key] input').value;
  if (!key) return;
  for (const box of event.currentTarget.querySelectorAll('.lab-input')) {
    if (box !== parent && box.querySelector('[data-lab-mode]').value === 'shared' &&
        box.querySelector('[data-lab-key] input').value === key) box.querySelector('[data-task-input]').value = field.value;
  }
}

function labCheckEditor(host, features, os, selected) {
  const platform = os === 'windows' ? 'windows' : 'linux';
  const checks = features.checks.filter(c => ['both',platform].includes(c.platform));
  const prefix = features.service_prefix;
  const services = selected.filter(id => id.startsWith(prefix)).map(id => id.slice(prefix.length));
  host.innerHTML = '<details class="lab-check-options"><summary>Readiness checks <span></span></summary>' +
    '<p>Checks run locally after setup. Guest sign-in is included with every service check.</p>' +
    '<div>' + checks.map(c => '<label class="check"><input type="checkbox" value="' + esc(c.id) + '"' +
      (selected.includes(c.id) ? ' checked' : '') + '><span>' + esc(c.label) + '<small>' + esc(c.detail) + '</small></span></label>').join('') +
    '</div><label>Other services to check<input type="text" maxlength="520" placeholder="e.g. ' +
    (os === 'windows' ? 'Spooler, W32Time' : 'nginx, ssh') + '" value="' + esc(services.join(', ')) + '">' +
    '<small>Enter service names separated by commas.</small></label></details>';
  const names = host.querySelector('input[type=text]');
  function read() {
    const values = [...Array.from(host.querySelectorAll(':checked:not(:disabled)'),field => field.value),
      ...names.value.split(',').map(v => v.trim()).filter(Boolean).map(v => prefix + v)];
    const rank = value => selected.includes(value) ? selected.indexOf(value) : selected.length;
    if (explicitLogin && !values.includes('login')) values.push('login');
    return values.sort((a,b) => rank(a) - rank(b));
  }
  const login = host.querySelector('input[value=login]');
  let explicitLogin = login?.checked;
  function update(event) {
    if (login) {
      if (event?.target === login) explicitLogin = login.checked;
      login.disabled = !!host.querySelector('input:checked:not([value=login])') || !!names.value.trim();
      login.checked = login.disabled || explicitLogin;
    }
    const values = read();
    names.setCustomValidity(values.length > features.max_checks ? 'Choose up to ' + features.max_checks + ' checks.' :
      new Set(values).size !== values.length ? 'Enter each service only once.' :
      values.some(k => k.startsWith(prefix) && !/^[a-z0-9][a-z0-9_.@-]{0,62}$/i.test(k.slice(prefix.length))) ?
        'Use a service name such as nginx or W32Time.' : '');
    const count = values.length + (login?.disabled && !explicitLogin ? 1 : 0);
    host.querySelector('summary span').textContent = count ? count + ' included' : 'Optional';
  }
  host.oninput = host.onchange = update;
  update();
  return read;
}

function labSharedFields(pack, values) {
  if (!pack.values) return '';
  const specs = new Map();
  for (const machine of pack.machines) for (const step of machine.editable_tasks || []) {
    for (const [key,value] of Object.entries(step.params || {})) {
      if (value?.shared && step.input_types?.[key]) specs.set(value.shared,step.input_types[key]);
    }
  }
  return '<fieldset class="lab-shared"><legend>Lab settings</legend><p>Set these once for this deployment. The saved defaults stay the same.</p>' +
    '<div class="form-grid">' + Object.entries(pack.values).map(([key,preset]) => {
      const label = key.replaceAll('_',' ').replace(/^./,letter => letter.toUpperCase());
      return '<label>' + esc(label) + paramControl(specs.get(key),scriptInputValue(values,key) ?? preset,
        'data-shared-input="' + esc(key) + '" autocomplete="off"') + '</label>';
    }).join('') + '</div></fieldset>';
}

function labCheckLabels(checks, features) {
  if (!checks?.length) return '';
  const all = checks.includes('login') ? checks : ['login',...checks];
  const labels = all.map(k => features?.checks.find(c => c.id === k)?.label || (k === 'login' ? 'Guest sign-in' : k.replace(/^service:/,'Service · ')));
  return '<p class="lab-check-labels"><span class="bi bi-check2-circle" aria-hidden="true"></span> ' +
    '<strong>Checks</strong> ' + esc(labels.join(', ')) + '</p>';
}

function labBaselineChoice(pack, selected) {
  if (pack.machines.some(m => m.source.kind === 'existing' || m.settings?.purpose === 'template')) return '';
  return '<div class="lab-baseline">' + wc('baseline','Save a clean reset point',selected) +
    '<p>After all checks pass, shut down the lab, save disk snapshots and start it again. ' +
    'Requires snapshot storage. You can reset to this point later.</p></div>';
}

function labPracticeNote(pack) {
  const has = step => pack.machines.some(m => m.tasks?.some(t => t.run === 'windows-practice-' + step));
  if (!has('directory')) return '';
  return '<div class="lab-practice-note"><strong>Practice company</strong><p>Five departments, security groups, disabled staff accounts and a screen saver policy scoped to the practice OU.' +
    (has('shares') ? ' Staff get an H: drive for their team’s share, with sample files and group permissions.' : '') +
    (has('intranet') ? ' The intranet runs on IIS.' : '') + ' Set an individual password before enabling a user.</p></div>';
}
