import Guacamole from 'guacamole-common-js';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.hash.slice(1));
const target = {node:params.get('node'), vmid:Number(params.get('vmid')), identity:params.get('identity')};
const kind = params.get('kind');
const login = $('#login'), saved = $('#saved'), screen = $('#screen');
const clip = $('dialog'), text = $('textarea');
const headers = {'Content-Type':'application/json', 'X-Proxmate-Server':params.get('server')};
let credential, active, clipboard = '';
let listenerCheck;

async function post(path, data, options = {}) {
  const response = await fetch(path, {method:'POST', headers, body:JSON.stringify(data), ...options});
  if (!response.ok) {
    if (response.status === 401) throw Error('Sign in to Proxmate and open this machine again.');
    const failure = await response.json().catch(() => ({}));
    throw Error(failure.error || 'The remote session is unavailable.');
  }
  return response;
}

function showLogin() {
  $('#manual').hidden = saved.checked;
  $('#user').disabled = $('#password').disabled = saved.checked;
  $('#password').value = '';
}

function dimensions() {
  return {width:Math.max(kind === 'ssh' ? 320 : 640, Math.min(3840, $('main').clientWidth)),
          height:Math.max(kind === 'ssh' ? 240 : 480, Math.min(2160, $('main').clientHeight))};
}

async function prepare() {
  const session = await (await fetch('/api/session')).json();
  if (!session.csrf) throw Error('Sign in to Proxmate, then open the machine again.');
  headers['X-CSRF-Token'] = session.csrf;
  const info = await (await post('/api/simple/machine', target)).json();
  if (!target.identity || info.identity !== target.identity || info.status !== 'running' ||
      !['rdp','ssh'].includes(kind) || info.platform !== (kind === 'rdp' ? 'windows' : 'linux'))
    throw Error('The selected VM has changed or stopped. Reopen it from Inventory.');
  const name = info.name || 'VM ' + info.vmid;
  $('#diagnose').href = '/#machine/' + [params.get('server'),target.node,target.vmid].map(encodeURIComponent).join('/') + '/troubleshoot';
  $('#diagnose').hidden = false;
  document.title = name + ' · Proxmate';
  $('#name').textContent = name;
  $('#state').textContent = kind.toUpperCase() + ' · ' + info.node + ' · VM ' + info.vmid;
  $('h1').textContent = kind === 'rdp' ? 'Windows desktop' : 'SSH terminal';
  $('use').setAttribute('href','/static/workspace-art.svg#' + (kind === 'rdp' ? 'jobs' : 'run-scripts'));
  $('#address').textContent = 'Sign in to ' + name + ' with a guest account.';
  $('#user').placeholder = kind === 'rdp' ? 'Administrator or DOMAIN\\user' : 'Linux username';
  credential = info.logins.find(item => item.id === info.connection.credential_id && item.platform === info.platform);
  if (credential && info.verified_at && info.addresses.some(a => a.host === info.connection.host)) {
    $('#saved-row span').textContent = 'Use verified login · ' + credential.name;
    $('#saved-row').hidden = false;
  }
  saved.checked = false;
  saved.onchange = showLogin;
  showLogin();
  $('fieldset').hidden = false;
  $('#start').hidden = false;
  $('#cad').hidden = kind !== 'rdp';
  $('#paste-tip').textContent = kind === 'ssh' ? 'Then right-click in the terminal to paste.' : 'Then paste in Windows with Ctrl+V.';
  $('#full').hidden = !document.fullscreenEnabled;
  ($('#saved-row').hidden ? $('#user') : saved).focus();
  // Overlap Windows PowerShell startup with sign-in. Opening still verifies the
  // live target and falls back to a fresh probe if preparation was unavailable.
  if (kind === 'rdp') listenerCheck = post('/remote/prepare', {...target,kind}).catch(() => {});
}

// One outstanding read per tab. Send input independently, preserving key and clipboard order.
function transport(channel, stop) {
  const tunnel = new Guacamole.Tunnel();
  const parser = new Guacamole.Parser();
  const decoder = new TextDecoder();
  const control = new AbortController();
  const queue = [];
  let writing = false;
  const send = (op, data = {}) => post('/remote/' + op, {channel, ...data}, {signal:control.signal});
  function failed(error) {
    if (!control.signal.aborted) stop(error.message);
  }
  tunnel.connect = async () => {
    parser.oninstruction = tunnel.oninstruction;
    try {
      while (!control.signal.aborted) {
        const response = await send('read');
        if (response.status !== 204)
          parser.receive(decoder.decode(await response.arrayBuffer(), {stream:true}));
      }
    } catch (error) { failed(error); }
  };
  async function flush() {
    try {
      while (queue.length && !control.signal.aborted)
        await send('write', {events:queue.splice(0, 16)});
    } catch (error) { failed(error); }
    writing = false;
  }
  tunnel.sendMessage = (...event) => {
    if (control.signal.aborted || event[0] === 'disconnect') return;
    const last = queue.at(-1);
    if (event[0] === 'mouse' && last?.[0] === 'mouse' && last[3] === event[3]) queue.pop();
    if (queue.length > 512) return stop('Connection too slow. Reconnect to resume.');
    queue.push(event);
    if (!writing) {
      writing = true;
      queueMicrotask(flush);
    }
  };
  tunnel.disconnect = () => {
    control.abort();
    post('/remote/close', {channel}, {keepalive:true}).catch(() => {});
  };
  return tunnel;
}

const keyboard = new Guacamole.Keyboard(screen);
const sink = new Guacamole.InputSink().getElement();
sink.setAttribute('aria-label','Remote keyboard');
sink.setAttribute('autocapitalize','off');
sink.spellcheck = false;
sink.tabIndex = -1;
$('#typing').onclick = () => sink.focus();
window.addEventListener('blur', () => keyboard.reset());
screen.addEventListener('focusout', () => keyboard.reset());

function start({channel, host, port}) {
  const client = new Guacamole.Client(transport(channel, stop));
  const display = client.getDisplay(), element = display.getElement();
  let resizeTimer, finished = false;
  function fit() {
    if (display.getWidth() && display.getHeight())
      display.scale(Math.min($('main').clientWidth/display.getWidth(), $('main').clientHeight/display.getHeight()));
  }
  function resize() {
    fit();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const {width,height} = dimensions();
      client.sendSize(width,height);
    }, 350);
  }
  function stop(message = '') {
    if (finished) return;
    finished = true;
    active = null;
    keyboard.reset();
    keyboard.onkeydown = keyboard.onkeyup = null;
    clearTimeout(resizeTimer);
    window.removeEventListener('resize',resize);
    client.disconnect();
    if (clip.open) clip.close();
    clipboard = text.value = sink.value = '';
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    screen.replaceChildren();
    screen.hidden = $('#tools').hidden = true;
    login.hidden = false;
    $('fieldset').disabled = false;
    $('#state').textContent = 'Disconnected';
    $('#error').textContent = message;
    $('#start').textContent = 'Reconnect';
    $('#start').disabled = false;
    (saved.checked ? $('#start') : $('#password')).focus();
  }
  active = {client,stop};
  screen.replaceChildren(element,sink);
  display.onresize = fit;
  client.onstatechange = state => {
    if (state === Guacamole.Client.State.CONNECTED) {
      localWorkspace.connected(params.get('server'), {node:target.node,vmid:target.vmid,name:$('#name').textContent},kind);
      $('#state').textContent = kind.toUpperCase() + ' · Connected';
      screen.focus();
      fit();
    }
    if (state === Guacamole.Client.State.DISCONNECTED) stop();
  };
  client.onerror = status => {
    const codes = Guacamole.Status.Code;
    if ([codes.UPSTREAM_NOT_FOUND, codes.UPSTREAM_UNAVAILABLE, codes.UPSTREAM_TIMEOUT].includes(status.code)) {
      const service = kind === 'rdp' ? 'Remote Desktop' : 'SSH';
      return stop(`The gateway couldn’t connect to ${host} on TCP port ${port}. Check that ${service} is running and the guest firewall allows this port from the gateway.`);
    }
    stop('Connection failed. Check the guest login, network and ' + (kind === 'ssh' ? 'SSH host key.' : 'Remote Desktop settings.'));
  };
  client.onclipboard = (stream, type) => {
    if (!type.startsWith('text/plain')) return stream.sendAck('Text only', 0x100);
    const reader = new Guacamole.StringReader(stream);
    let value = '';
    reader.ontext = chunk => { value = (value + chunk).slice(0,16384); };
    reader.onend = () => { if (!finished) clipboard = value; };
  };
  keyboard.onkeydown = key => { client.sendKeyEvent(1,key); return false; };
  keyboard.onkeyup = key => client.sendKeyEvent(0,key);
  for (const mouse of [new Guacamole.Mouse(element), new Guacamole.Mouse.Touchscreen(element)]) {
    mouse.onEach(['mousedown','mousemove','mouseup'], event => {
      if (event.type === 'mousedown') screen.focus();
      client.sendMouseState(event.state,true);
      event.preventDefault();
    });
  }
  window.addEventListener('resize',resize);
  login.hidden = true;
  $('#tools').hidden = screen.hidden = false;
  $('#state').textContent = 'Connecting…';
  client.connect();
}

login.onsubmit = async event => {
  event.preventDefault();
  if (active || $('#start').disabled) return;
  $('#error').textContent = '';
  $('#start').disabled = $('fieldset').disabled = true;
  $('#start').textContent = 'Verifying guest…';
  try {
    const auth = saved.checked ? {saved:true, credential_id:credential.id} :
      {username:$('#user').value, password:$('#password').value};
    $('#password').value = '';
    await listenerCheck;
    const reply = await post('/remote/open',{...target,kind,...dimensions(),...auth});
    start(await reply.json());
  } catch (error) {
    active?.stop();
    $('#error').textContent = error.message;
    $('#start').disabled = $('fieldset').disabled = false;
    $('#start').textContent = 'Try again';
  }
};

$('#end').onclick = () => active?.stop();
window.addEventListener('pagehide', () => active?.stop());
$('#cad').onclick = () => {
  const keys = [0xffe3,0xffe9,0xffff];
  for (const key of keys) active.client.sendKeyEvent(1,key);
  for (const key of keys.reverse()) active.client.sendKeyEvent(0,key);
  screen.focus();
};
$('#clip').onclick = () => {
  text.value = clipboard;
  clip.showModal();
  text.select();
};
$('#close').onclick = () => clip.close();
clip.onclose = () => { text.value = ''; if (active) screen.focus(); };
$('#send').onclick = () => {
  const writer = new Guacamole.StringWriter(active.client.createClipboardStream('text/plain'));
  writer.sendText(text.value);
  writer.sendEnd();
  clip.close();
};
$('#full').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
  screen.focus();
};
document.onfullscreenchange = () => {
  const label = document.fullscreenElement ? 'Exit full screen' : 'Full screen';
  $('#full span').textContent = $('#full').title = label;
  $('#full').setAttribute('aria-label', label);
};
prepare().catch(error => {
  $('#address').textContent = '';
  $('#state').textContent = 'Unavailable';
  $('#error').textContent = error.message;
});
