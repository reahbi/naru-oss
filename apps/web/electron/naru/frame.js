// naru desktop frame (2026-12-06): the window's own page, under the computer views.
// The computers are switched from each page's own computer button (the sidebar's),
// so this page has no list of its own. It shows only when no computer view does:
//   cover  — the open computer did not answer: say so, try again, or go to another computer
//   rename — a computer's one-character name, from the computer button's right-click menu
// Its colours are the open computer page's (main.js reads them), so it never looks like another app.
const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const cover = $('cover');
const renamePanel = $('rename-panel');
const renameInput = $('rename-seal');
const renameError = $('rename-error');

// The page's tokens (HSL triplets such as "220 50% 97%"), written over frame.css's fallback.
const VARS = {
  '--bg': 'background', '--card': 'card', '--border': 'border', '--fg': 'foreground',
  '--muted': 'muted', '--primary': 'primary', '--on-primary': 'onPrimary',
};
const TRIPLET = /^\d{1,3}(\.\d+)? \d{1,3}(\.\d+)?% \d{1,3}(\.\d+)?%$/;
const fill = (text, values) => String(text ?? '').replace(/\{\{(\w+)\}\}/g, (_, key) => values[key] ?? '');

function paint(look) {
  const colors = look?.colors;
  for (const [name, key] of Object.entries(VARS)) {
    const value = colors && typeof colors[key] === 'string' && TRIPLET.test(colors[key]) ? `hsl(${colors[key]})` : '';
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  }
  root.classList.toggle('dark', Boolean(colors) && look.dark === true);
  root.classList.toggle('light', Boolean(colors) && look.dark !== true);
}

const sealOf = (host) => host.seal || [...String(host.name || '?')][0]?.toUpperCase() || '?';

function renderCover(state) {
  const text = state.text || {};
  const host = state.hosts.find((entry) => entry.id === state.cover?.hostId);
  cover.hidden = !host;
  if (!host) return;
  const name = host.caption || host.name;
  $('cover-seal').textContent = sealOf(host);
  $('cover-title').textContent = fill(text.coverTitle, { name });
  $('cover-body').textContent = text.coverBody || '';
  $('cover-retry').textContent = text.coverRetry || 'Try again';
  const others = state.hosts.filter((entry) => entry.id !== host.id);
  $('cover-others-block').hidden = others.length === 0;
  $('cover-others-label').textContent = text.coverOthers || '';
  $('cover-others').replaceChildren(...others.map((entry) => {
    const online = state.status?.[entry.id]?.online === true;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `computer${online ? '' : ' offline'}`;
    button.dataset.hostId = entry.id;
    const mark = document.createElement('span');
    mark.className = 'mark';
    mark.textContent = sealOf(entry);
    const label = document.createElement('span');
    label.textContent = entry.caption || entry.name;
    button.append(mark, label);
    button.addEventListener('click', () => window.naru.select(entry.id));
    return button;
  }));
}

let text = {};
function render(state) {
  text = state.text || text;
  paint(state.look);
  renderCover(state);
  $('rename-cancel').textContent = text.renameCancel || 'Cancel';
  $('rename-save').textContent = text.renameSave || 'Save';
  $('rename-body').textContent = text.renameBody || '';
}

$('cover-retry').addEventListener('click', () => window.naru.retry());

// Rename, opened from a computer's right-click menu. The views step aside while it is open.
let renaming = null;

async function closeRename() {
  renaming = null;
  renamePanel.hidden = true;
  await window.naru.panel(false);
}

window.naru.onRenameStart(async (target) => {
  renaming = target.hostId;
  $('rename-title').textContent = fill(text.renameTitle, { name: target.name });
  renameInput.value = target.seal;
  renameError.textContent = '';
  renamePanel.hidden = false;
  await window.naru.panel(true);
  renameInput.focus();
  renameInput.select();
});
$('rename-cancel').addEventListener('click', closeRename);
renamePanel.addEventListener('keydown', (event) => { if (event.key === 'Escape') void closeRename(); });
$('rename-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  renameError.textContent = '';
  const result = await window.naru.renameSeal(renaming, renameInput.value);
  if (result?.ok) await closeRename();
  else renameError.textContent = result?.error || '';
});

window.naru.onState(render);
window.naru.getState().then(render);
