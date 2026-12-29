// naru desktop (computer-screen.md §14): UI controller for the remote screen window's
// top bar, entry toast banner, fullscreen top handle, and right-side guide panel.
const api = window.naruRemoteFrame;

const $ = (id) => document.getElementById(id);

const fsHandle = $('fs-handle');
const topbar = $('topbar');
const entryBanner = $('entry-banner');
const guidePanel = $('guide-panel');

const statusLabel = $('status-label');
const computerName = $('computer-name');
const osTag = $('os-tag');
const btnHangul = $('btn-hangul');
const hangulLabel = $('hangul-label');
const btnCapture = $('btn-capture');
const captureLabel = $('capture-label');
const captureKbd = $('capture-kbd');
const btnReturn = $('btn-return');
const returnLabel = $('return-label');
const returnKbd = $('return-kbd');
const btnGuide = $('btn-guide');
const btnClose = $('btn-close');
const closeLabel = $('close-label');
const entryBannerText = $('entry-banner-text');
const btnBannerClose = $('btn-banner-close');
const btnGuideClose = $('btn-guide-close');
const guideTitle = $('guide-title');
const guideSubtitle = $('guide-subtitle');
const guideModeTitle = $('guide-mode-title');
const guideModeDesc = $('guide-mode-desc');
const btnGuideCapture = $('btn-guide-capture');
const guideHangulTitle = $('guide-hangul-title');
const guideHangulDesc = $('guide-hangul-desc');
const btnGuideHangulRelay = $('btn-guide-hangul-relay');
const guideShortcutsTitle = $('guide-shortcuts-title');
const shortcutList = $('shortcut-list');
const guideTypingTitle = $('guide-typing-title');
const typingList = $('typing-list');
const guideLimitNote = $('guide-limit-note');

let latestState = null;
let lastHangulPulseSeq = 0;
let hangulPulseTimer = null;

function flashHangulButton() {
  btnHangul.classList.remove('is-pulsing');
  void btnHangul.offsetWidth;
  btnHangul.classList.add('is-pulsing');
  if (hangulPulseTimer) clearTimeout(hangulPulseTimer);
  hangulPulseTimer = setTimeout(() => {
    hangulPulseTimer = null;
    btnHangul.classList.remove('is-pulsing');
  }, 260);
}

function render(state) {
  if (!state) return;
  latestState = state;
  const s = state.strings || {};
  const keys = state.shortcuts || {};

  document.documentElement.lang = state.language || 'en';
  document.body.classList.toggle('capture-on', Boolean(state.captureMode));
  document.body.classList.toggle('fullscreen', Boolean(state.fullscreen));
  document.body.classList.toggle('bar-collapsed', Boolean(state.fullscreen && !state.barRevealed));
  document.body.classList.toggle('banner-open', Boolean(state.bannerVisible && (!state.fullscreen || state.barRevealed)));

  const showBar = !state.fullscreen || Boolean(state.barRevealed);
  fsHandle.hidden = !state.fullscreen || showBar;
  topbar.hidden = !showBar;
  entryBanner.hidden = !state.bannerVisible || !showBar;
  guidePanel.hidden = !state.guideOpen;

  statusLabel.textContent = state.captureMode ? (s.badgeCapture || 'Remote · Keys locked') : (s.badgeNormal || 'Remote');
  computerName.textContent = state.name || '';
  if (state.remoteOsLabel) {
    osTag.textContent = state.remoteOsLabel;
    osTag.hidden = false;
  } else {
    osTag.hidden = true;
  }

  hangulLabel.textContent = s.hangulBtn || 'IME';
  btnHangul.title = s.hangulTooltip || '';
  const pulseSeq = Number(state.hangulPulseSeq) || 0;
  if (pulseSeq > lastHangulPulseSeq) {
    lastHangulPulseSeq = pulseSeq;
    flashHangulButton();
  }

  captureLabel.textContent = state.captureMode ? (s.captureOn || 'Key Lock ON') : (s.captureOff || 'Key Lock OFF');
  captureKbd.textContent = keys.capture || '';
  btnCapture.setAttribute('aria-pressed', String(Boolean(state.captureMode)));
  btnCapture.title = s.captureTooltip || '';

  returnLabel.textContent = s.returnNaru || 'Back to naru';
  returnKbd.textContent = keys.returnNaru || '';
  btnReturn.title = s.returnTooltip || '';

  btnGuide.setAttribute('aria-expanded', String(Boolean(state.guideOpen)));
  btnGuide.title = s.guideTooltip || '';

  closeLabel.textContent = s.endRemote || 'End';
  btnClose.title = s.endTooltip || '';

  entryBannerText.textContent = state.bannerText || '';

  guideTitle.textContent = s.guideTitle || 'Remote Controls';
  guideSubtitle.textContent = state.name ? `${state.name}${state.remoteOsLabel ? ` · ${state.remoteOsLabel}` : ''}` : '';
  guideModeTitle.textContent = state.captureMode ? (s.modeOnTitle || 'Key Lock is ON') : (s.modeOffTitle || 'Key Lock is OFF');
  guideModeDesc.textContent = state.captureMode ? (s.modeOnDesc || '') : (s.modeOffDesc || '');
  btnGuideCapture.setAttribute('aria-checked', String(Boolean(state.captureMode)));

  guideHangulTitle.textContent = s.hangulRelayTitle || 'Auto-relay Right Alt as input switch';
  guideHangulDesc.textContent = s.hangulRelayDesc || '';
  btnGuideHangulRelay.setAttribute('aria-checked', String(Boolean(state.hangulRelay)));

  guideShortcutsTitle.textContent = s.shortcutsHeading || 'Shortcuts';
  shortcutList.textContent = '';
  for (const item of state.shortcutItems || []) {
    const li = document.createElement('li');
    li.className = 'shortcut-item';
    const main = document.createElement('div');
    main.className = 'shortcut-item-main';
    const name = document.createElement('div');
    name.className = 'shortcut-item-name';
    name.textContent = item.name;
    const desc = document.createElement('div');
    desc.className = 'shortcut-item-desc';
    desc.textContent = item.desc;
    main.append(name, desc);
    const kbd = document.createElement('kbd');
    kbd.textContent = item.key;
    li.append(main, kbd);
    shortcutList.append(li);
  }

  guideTypingTitle.textContent = s.typingHeading || 'Typing & Controls';
  typingList.textContent = '';
  for (const tip of state.typingTips || []) {
    const li = document.createElement('li');
    li.textContent = tip;
    typingList.append(li);
  }

  guideLimitNote.textContent = state.limitNote || '';
}

btnHangul.addEventListener('click', () => api.toggleHangul());
btnCapture.addEventListener('click', () => api.toggleCapture());
btnGuideCapture.addEventListener('click', () => api.toggleCapture());
btnGuideHangulRelay.addEventListener('click', () => api.toggleHangulRelay());
btnReturn.addEventListener('click', () => api.returnToNaru());
btnGuide.addEventListener('click', () => api.toggleGuide());
btnGuideClose.addEventListener('click', () => api.toggleGuide(false));
btnClose.addEventListener('click', () => api.closeWindow());
btnBannerClose.addEventListener('click', () => api.dismissBanner());

fsHandle.addEventListener('mouseenter', () => api.setBarHover(true));
fsHandle.addEventListener('click', () => api.setBarHover(true));
topbar.addEventListener('mouseenter', () => api.setBarHover(true));
topbar.addEventListener('mouseleave', () => api.setBarHover(false));
entryBanner.addEventListener('mouseenter', () => api.setBarHover(true));
entryBanner.addEventListener('mouseleave', () => api.setBarHover(false));

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && latestState?.guideOpen) {
    event.preventDefault();
    api.toggleGuide(false);
  }
});

api.onState(render);
void api.getState().then(render).catch(() => undefined);
