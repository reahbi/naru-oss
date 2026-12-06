// naru desktop rail: one button per computer (dot = reachable, badge =
// approvals waiting), Ctrl/Cmd+1..9 from the app menu, "+" to add a computer.
const hostsEl = document.getElementById('hosts');
const panel = document.getElementById('add-panel');
const form = document.getElementById('add-form');
const address = document.getElementById('address');
const errorEl = document.getElementById('add-error');
const reconnect = document.getElementById('reconnect');
const renamePanel = document.getElementById('rename-panel');
const renameInput = document.getElementById('rename-seal');
const renameError = document.getElementById('rename-error');

const initials = (name) => (String(name || '?').replace(/[^A-Za-z0-9가-힣 -]/g, '').split(/[\s-]+/).filter(Boolean).map((part) => part[0]).join('').slice(0, 2) || '?').toUpperCase();
const shortcut = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl+';

// A theme pack's colours (docs/specs/theming.md): the page's tokens, written over rail.css's.
const PACK_VARS = {
  '--bg': 'secondary', '--border': 'border', '--fg': 'foreground', '--muted': 'muted', '--button': 'card',
  '--primary': 'primary', '--on-primary': 'onPrimary', '--seal': 'foreground', '--seal-line': 'muted', '--seal-off': 'muted',
};
const TRIPLET = /^\d{1,3}(\.\d+)? \d{1,3}(\.\d+)?% \d{1,3}(\.\d+)?%$/;

function render(state) {
  // The look the open computer's page wears; rail.css draws the seals from it.
  if (state.look?.style) document.documentElement.dataset.naruUi = state.look.style;
  document.documentElement.classList.toggle('dark', state.look?.dark === true);
  const colors = state.look?.colors;
  for (const [name, key] of Object.entries(PACK_VARS)) {
    const value = colors && typeof colors[key] === 'string' && TRIPLET.test(colors[key]) ? `hsl(${colors[key]})` : '';
    if (value) document.documentElement.style.setProperty(name, value);
    else document.documentElement.style.removeProperty(name);
  }
  reconnect.hidden = !state.hosts.some((host) => host.localMode && host.tsReachable);
  hostsEl.replaceChildren(...state.hosts.map((host, index) => {
    const status = state.status[host.id] || {};
    const button = document.createElement('button');
    button.className = `rail-button${host.id === state.activeHostId ? ' active' : ''}${host.localMode ? ' local-mode' : ''}${status.online ? '' : ' offline'}`;
    button.dataset.hostId = host.id;
    button.title = `${host.name}${index < 9 ? ` (${shortcut}${index + 1})` : ''}${host.localMode ? ' — local mode' : ''}`;
    button.setAttribute('aria-label', host.name);
    // Only the 수묵 look gives .seal a box and shows the caption (rail.css).
    const seal = document.createElement('span');
    seal.className = 'seal';
    seal.textContent = host.seal || initials(host.name);
    const dot = document.createElement('span');
    dot.className = `dot${status.online ? ' online' : ''}`;
    seal.append(dot);
    button.append(seal);
    const caption = document.createElement('span');
    caption.className = 'caption';
    caption.textContent = host.caption || String(host.name || '').split(/[\s-]+/)[0].slice(0, 8);
    button.append(caption);
    if (status.pendingApprovals > 0) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.dataset.naru = 'approvals';
      badge.textContent = String(status.pendingApprovals);
      seal.append(badge);
    }
    if (host.localMode) {
      const mode = document.createElement('span');
      mode.className = 'mode';
      mode.textContent = 'local';
      seal.append(mode);
    }
    button.addEventListener('click', () => window.naru.select(host.id));
    button.addEventListener('contextmenu', (event) => { event.preventDefault(); window.naru.hostMenu(host.id); });
    return button;
  }));
}

reconnect.addEventListener('click', () => window.naru.reconnectTsNet());
async function openAdd() {
  errorEl.textContent = '';
  address.value = '';
  renamePanel.hidden = true;
  panel.hidden = false;
  await window.naru.showAdd(true);
  address.focus();
}
document.getElementById('add').addEventListener('click', openAdd);
// naru (2026-11-27): "Add a computer" from the sidebar's computer button.
window.naru.onOpenAdd?.(openAdd);
document.getElementById('add-cancel').addEventListener('click', async () => {
  panel.hidden = true;
  await window.naru.showAdd(false);
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorEl.textContent = '';
  const result = await window.naru.add(address.value);
  if (result?.ok) {
    panel.hidden = true;
    await window.naru.showAdd(false);
  } else {
    errorEl.textContent = result?.error || 'Could not add that computer.';
  }
});

// Rename, opened from a computer's right-click menu. Takes the add panel's place.
let renaming = null;

async function closeRename() {
  renaming = null;
  renamePanel.hidden = true;
  await window.naru.showAdd(false);
}

window.naru.onRenameStart(async (target) => {
  renaming = target.hostId;
  panel.hidden = true;
  document.getElementById('rename-name').textContent = target.name;
  renameInput.value = target.seal;
  renameError.textContent = '';
  renamePanel.hidden = false;
  await window.naru.showAdd(true);
  renameInput.focus();
  renameInput.select();
});
document.getElementById('rename-cancel').addEventListener('click', closeRename);
renamePanel.addEventListener('keydown', (event) => { if (event.key === 'Escape') void closeRename(); });
document.getElementById('rename-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  renameError.textContent = '';
  const result = await window.naru.renameSeal(renaming, renameInput.value);
  if (result?.ok) await closeRename();
  else renameError.textContent = result?.error || 'Could not rename that computer.';
});

window.naru.onState(render);
window.naru.getState().then(render);
