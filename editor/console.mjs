import RFB from '@novnc/novnc';

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.hash.slice(1));
const headers = {'Content-Type':'application/json', 'X-Proxmate-Server':params.get('server')};
const target = params.has('job_id') ? {job_id:params.get('job_id')} :
  {node:params.get('node'), vmid:Number(params.get('vmid')), identity:params.get('identity')};
if (params.has('run_id')) target.run_id = params.get('run_id');
const screen = $('#screen');
let session;

async function post(op, data, options = {}) {
  const res = await fetch('/remote/' + op, {method:'POST', headers, body:JSON.stringify(data), ...options});
  if (!res.ok) {
    const problem = await res.json().catch(() => ({}));
    throw Error(problem.error || 'Could not contact Proxmate. Check your connection and try again.');
  }
  return res;
}

// noVNC accepts a binary channel. Keep the Proxmox WebSocket on the dashboard,
// using independent reads and ordered, bounded input writes for our HTTP server.
function transport(channel, fail) {
  const control = new AbortController();
  const queue = [];
  let writing = false, pending = 0, input = false;
  const send = (op, data = {}) => post(op, {channel, ...data}, {signal:control.signal});
  const socket = {
    binaryType:'arraybuffer', protocol:'binary', readyState:1,
    onopen:null, onmessage:null, onerror:null, onclose:null,
    noteInput() { input = true; },
    send(data) {
      if (socket.readyState !== 1) return;
      // The library reuses the buffer immediately after send().
      const copy = new Uint8Array(data).slice();
      pending += copy.length;
      if (pending > 524288) return fail('The connection fell behind. Reconnect to resume.');
      queue.push(copy);
      if (!writing) drain();
    },
    close() {
      if (socket.readyState !== 1) return;
      socket.readyState = 3;
      control.abort();
      post('close', {channel}, {keepalive:true}).catch(() => {});
      socket.onclose?.({code:1000, wasClean:true});
    },
    async read() {
      try {
        while (!control.signal.aborted) {
          const response = await send('read');
          if (response.status === 204) continue;
          const data = await response.arrayBuffer();
          if (!control.signal.aborted) socket.onmessage({data});
        }
      } catch (error) {
        if (!control.signal.aborted) fail(error.message);
      }
    }
  };
  async function drain() {
    writing = true;
    try {
      while (pending && !control.signal.aborted) {
        const bytes = new Uint8Array(Math.min(pending, 32768));
        for (let n = 0; n < bytes.length;) {
          const next = queue[0], count = Math.min(bytes.length - n, next.length);
          bytes.set(next.subarray(0, count), n);
          if (count === next.length) queue.shift();
          else queue[0] = next.subarray(count);
          n += count;
        }
        pending -= bytes.length;
        const touched = input;
        input = false;
        await send('write', {bytes:btoa(String.fromCharCode(...bytes)), input:touched});
      }
    } catch (error) {
      if (!control.signal.aborted) fail(error.message);
    } finally { writing = false; }
  }
  return socket;
}

function label(button, text) {
  button.querySelector('span').textContent = text;
  button.title = text;
  button.setAttribute('aria-label', text);
}

function shortcuts(show) {
  $('#shortcuts').hidden = !show;
  $('#keys').setAttribute('aria-expanded', String(show));
}

function access(viewOnly) {
  session.rfb.viewOnly = viewOnly;
  shortcuts(false);
  $('#keys').hidden = viewOnly;
  $('#state').textContent = (viewOnly ? 'Watching' : 'Console') + ' · ' + session.info;
  $('#control').setAttribute('aria-pressed', String(!viewOnly));
  $('#control i').className = 'bi bi-' + (viewOnly ? 'mouse' : 'eye');
  label($('#control'), viewOnly ? 'Take control' : 'View only');
  if (viewOnly) session.rfb.blur();
  else session.rfb.focus();
}

function finish(current, error) {
  if (session !== current) return;
  session = null;
  clearTimeout(current.timer);
  current.rfb?.disconnect();
  current.socket?.close();
  screen.hidden = true;
  screen.replaceChildren();
  shortcuts(false);
  $('#tools').hidden = true;
  $('form').hidden = false;
  $('#state').textContent = 'Disconnected';
  $('h1').textContent = error ? 'Console unavailable' : 'Console closed';
  $('#message').setAttribute('role', error ? 'alert' : 'status');
  $('#message').textContent = error || 'Closing this tab leaves the VM running.';
  $('#start').hidden = false;
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

async function open(current) {
  const reply = await (await post('console', target)).json();
  if (session !== current) {
    if (reply.channel) post('close', {channel:reply.channel}, {keepalive:true}).catch(() => {});
    return;
  }
  if (reply.waiting) {
    $('#state').textContent = 'Waiting for startup';
    $('h1').textContent = 'Waiting for the VM';
    $('#message').textContent = 'The display will open as soon as the build starts the VM. You can leave this tab open.';
    current.timer = setTimeout(() => open(current).catch(error => finish(current, error.message)), 3000);
    return;
  }
  current.info = reply.node + ' · VM ' + reply.vmid;
  document.title = reply.name + ' · Console · Proxmate';
  $('#name').textContent = reply.name;
  $('#state').textContent = 'Connecting…';
  $('form').hidden = true;
  screen.hidden = false;
  const fail = message => finish(current, message);
  const socket = current.socket = transport(reply.channel, fail);
  const rfb = current.rfb = new RFB(screen, socket, {shared:true, credentials:{password:reply.password}});
  rfb.scaleViewport = true;
  rfb.showDotCursor = true;
  rfb.background = '#070c12';
  rfb.viewOnly = params.get('watch') === '1';
  current.timer = setTimeout(() => fail('The display did not respond. Try reconnecting.'), 20000);
  rfb.addEventListener('connect', () => {
    clearTimeout(current.timer);
    if (session !== current) return;
    localWorkspace.connected(params.get('server'),reply,'console');
    $('#tools').hidden = false;
    $('#full').hidden = !document.fullscreenEnabled;
    label($('#size'), 'Actual size');
    access(rfb.viewOnly);
  });
  rfb.addEventListener('disconnect', () => fail('The display closed. Reconnect when the VM is running.'));
  rfb.addEventListener('credentialsrequired', () => fail('The console ticket expired. Reconnect for a fresh one.'));
  rfb.addEventListener('securityfailure', () => fail('Proxmox declined this console session. Try reconnecting.'));
  socket.read();
}

async function start() {
  const current = session = {};
  $('#start').hidden = true;
  $('h1').textContent = 'Opening console';
  $('#message').setAttribute('role','status');
  $('#message').textContent = 'Checking this machine in Proxmate…';
  $('#state').textContent = 'Checking session…';
  try {
    const account = await (await fetch('/api/session')).json();
    if (!account.csrf) throw Error('Sign in to Proxmate, then reopen the machine.');
    headers['X-CSRF-Token'] = account.csrf;
    if (current === session) await open(current);
  } catch (error) { finish(current, error.message); }
}

for (const event of ['keydown','pointerdown','pointermove','wheel']) {
  screen.addEventListener(event, () => {
    if (session?.rfb && !session.rfb.viewOnly) session.socket.noteInput();
  }, {capture:true, passive:true});
}
const keys = [['Esc',0xff1b,'Escape'], ...Array.from({length:12}, (_,i) => ['F'+(i+1), 0xffbe+i]),
  ['Del',0xffff,'Delete'],['Enter',0xff0d],['Tab',0xff09]];
for (const [name, symbol, code] of keys) {
  const button = document.createElement('button');
  button.textContent = name;
  button.onclick = () => {
    session.socket.noteInput();
    session.rfb.sendKey(symbol, code || name);
    session.rfb.focus();
  };
  $('#shortcuts').append(button);
}
$('#cad').onclick = () => {
  session.socket.noteInput();
  session.rfb.sendCtrlAltDel();
  session.rfb.focus();
};
$('#keys').onclick = () => shortcuts($('#shortcuts').hidden);
$('#control').onclick = () => access(!session.rfb.viewOnly);
$('#size').onclick = () => {
  const rfb = session.rfb;
  rfb.scaleViewport = !rfb.scaleViewport;
  label($('#size'), rfb.scaleViewport ? 'Actual size' : 'Fit to window');
};
$('#full').onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen();
};
document.addEventListener('fullscreenchange', () => label($('#full'), document.fullscreenElement ? 'Exit full screen' : 'Full screen'));
$('#end').onclick = () => finish(session);
$('form').onsubmit = event => { event.preventDefault(); if (!session) start(); };
window.addEventListener('pagehide', () => { if (session) finish(session); });
start();
