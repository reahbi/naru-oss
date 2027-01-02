// naru desktop (2026-12-03, docs/specs/i18n.md): extensible locale table for Electron
// menus, notifications, dialogs, browser context menus, and the memo overlay.
// English (`en`) is the canonical fallback; new languages drop in as another key.
import fs from 'node:fs/promises';
import path from 'node:path';

export const STRINGS = {
  en: {
    'menu.view': 'View',
    'menu.reload': 'Reload',
    'menu.devTools': 'Developer Tools',
    'menu.quickAsk': 'Quick Ask',
    'menu.quickAskTaken': 'Quick Ask (shortcut taken by another app)',
    'menu.quickVoiceAsk': 'Quick Voice Ask',
    'menu.quickVoiceAskTaken': 'Quick Voice Ask (shortcut taken by another app)',
    'menu.quickSnapshot': 'Capture Window to Chat',
    'menu.quickSnapshotTaken': 'Capture Window (shortcut taken by another app)',
    'menu.computers': 'Computers',
    'menu.toggleRemote': 'Switch Remote Screen',
    'remote.badgeNormal': 'Remote',
    'remote.badgeCapture': 'Key Lock',
    'remote.kbWinShort': 'Win',
    'remote.kbMacShort': 'Mac',
    'remote.kbWinLabel': 'Windows',
    'remote.kbMacLabel': 'Mac',
    'remote.kbModeTitle': 'Keyboard Mode',
    'remote.kbModeTooltip': 'Switch between Windows and Mac keyboard habits',
    'remote.kbSummaryWinToMacAsWin': 'Ctrl+C/V → ⌘C/V · Right Alt switches input',
    'remote.kbSummaryWinToMacAsMac': 'Win+C/V → ⌘C/V · Ctrl+Space switches input',
    'remote.kbSummaryMacToWinAsMac': '⌘C/V → Ctrl+C/V · ⌃Space / Right ⌥ switches input',
    'remote.kbSummaryMacToWinAsWin': 'Ctrl+C/V → Ctrl+C/V · Right ⌥ switches input',
    'remote.hangulBtn': 'IME',
    'remote.hangulTooltip': 'Switch remote input language (Hangul key · Right Alt · {{key}})',
    'remote.hangulRelayTitle': 'Right Alt input switch',
    'remote.hangulRelayDesc': 'Use Right Alt / Option as a one-tap input switch.',
    'remote.captureOn': 'Key Lock ON',
    'remote.captureOff': 'Key Lock',
    'remote.captureTooltip': 'Send local shortcuts (Alt+Space, close window, etc.) to the remote computer ({{key}})',
    'remote.returnNaru': 'Back to naru',
    'remote.returnTooltip': 'Return to naru while keeping remote open ({{key}})',
    'remote.guideTooltip': 'Shortcuts & keyboard guide ({{key}})',
    'remote.endRemote': 'End',
    'remote.endTooltip': 'Close this remote window',
    'remote.bannerNormal': '{{name}} · {{returnKey}} Back to naru · {{captureKey}} Key Lock · {{guideKey}} Guide',
    'remote.bannerCaptureOn': 'Key Lock ON — outside shortcuts go to remote · {{captureKey}} to unlock',
    'remote.bannerCaptureOff': 'Key Lock OFF — local shortcuts work as usual',
    'remote.bannerKbWindows': 'Windows keyboard mode — {{summary}}',
    'remote.bannerKbMac': 'Mac keyboard mode — {{summary}}',
    'remote.bannerFullscreen': 'Full screen · Hover top edge or press {{returnKey}} to return to naru',
    'remote.guideTitle': 'Remote Guide',
    'remote.modeOnTitle': 'Key Lock',
    'remote.modeOnDesc': 'Outside shortcuts go straight to the remote computer.',
    'remote.modeOffTitle': 'Key Lock',
    'remote.modeOffDesc': 'Block local shortcuts and send them to the remote computer.',
    'remote.shortcutsHeading': 'Shortcuts',
    'remote.shortcutReturnName': 'Switch naru ↔ Remote',
    'remote.shortcutCaptureName': 'Toggle Key Lock',
    'remote.shortcutHangulName': 'Switch Input Language',
    'remote.shortcutGuideName': 'Show / Hide Guide',
    'remote.typingHeading': 'Typing Tips',
    'remote.tipHangulWin': 'Input switch: Hangul key, Right Alt, {{key}}, or [IME]. Keep your PC in English.',
    'remote.tipHangulMac': 'Input switch: Right Option, Hangul key, {{key}}, or Ctrl+Space. Keep your Mac in English.',
    'remote.tipHangulWinToMacAsWin': 'Input switch: Windows Hangul key, Right Alt, {{key}}, or [IME]. Keep your PC in English.',
    'remote.tipHangulWinToMacAsMac': 'Input switch: Ctrl+Space (Mac default), Hangul key, {{key}}, or [IME]. Keep your PC in English.',
    'remote.tipHangulMacToWinAsMac': 'Input switch: ⌃Space, Right ⌥, {{key}}, or [IME]. Keep your Mac in English.',
    'remote.tipHangulMacToWinAsWin': 'Input switch: Right ⌥ (Option), Hangul key, {{key}}, or [IME]. Keep your Mac in English.',
    'remote.tipHangulGeneric': 'Input switch: Hangul key, Right Alt/Option, {{key}}, or [IME]. Keep your device in English.',
    'remote.tipCopyWinToMacAsWin': 'Copy & paste: Ctrl+C / V works as Mac ⌘C / V.',
    'remote.tipCopyWinToMacAsMac': 'Copy & paste: Win+C / V works as Mac ⌘C / V; Ctrl stays Control.',
    'remote.tipCopyMacToWinAsMac': 'Copy & paste: ⌘C / V works as Windows Ctrl+C / V.',
    'remote.tipCopyMacToWinAsWin': 'Copy & paste: Ctrl+C / V works as Windows Ctrl+C / V.',
    'remote.tipCopySame': 'Copy & paste: use your usual shortcut (clipboard syncs).',
    'remote.tipFullscreen': 'Exit full screen: hover the top edge or hold Esc.',
    'remote.limitNoteMac': 'Cmd+Tab and Spotlight always stay on your Mac. Leaving this window releases Key Lock.',
    'remote.limitNoteWin': 'Ctrl+Alt+Del and Win+L stay on your PC. For Alt+Tab inside remote, turn on Key Lock in full screen.',
    'host.rename': 'Rename',
    'host.moveUp': 'Move up',
    'host.moveDown': 'Move down',
    'host.reload': 'Reload',
    'host.remove': 'Remove',
    'host.hubDefault': 'the hub',
    'host.removeHubUnreachable': 'Could not reach {{hub}}, so this computer was not removed. Check that the hub is turned on.',
    'host.reconnectTsNet': 'Open again by its ts.net address',
    'frame.coverTitle': '{{name}} is not answering',
    'frame.coverBody': 'It may be off or restarting. naru opens it again by itself once it answers.',
    'frame.coverRetry': 'Try again',
    'frame.coverOthers': 'Or go to another computer',
    'frame.renameTitle': 'Rename {{name}}',
    'frame.renameBody': 'One character for the computer button and the flow map. Leave it empty to go back to the default.',
    'frame.renameCancel': 'Cancel',
    'frame.renameSave': 'Save',
    'frame.renameGone': 'That computer is gone.',
    'frame.renameOne': 'Use a single character.',
    'frame.renameHubOff': 'Could not sign in to {{hub}}. Is it on?',
    'frame.renameNotSaved': '{{hub}} did not save it. Is it on and up to date?',
    'notify.quickAskTaken': '{{accelerator}} is used by another app (such as ChatGPT), so the Quick Ask shortcut could not be turned on. Disable that app\'s shortcut and reopen naru.',
    'notify.quickSnapshotTaken': '{{accelerator}} is used by another app, so window capture could not be turned on.',
    'notify.snapshotNeedOtherApp': 'Switch to another app window first, then press {{accelerator}} to capture it.',
    'notify.snapshotPermissionDenied': 'Screen Recording permission is needed for window capture. Allow naru in System Settings › Privacy & Security › Screen Recording (after updates, re-allow it if reset).',
    'notify.snapshotSensitiveBlocked': 'Skipped capturing {{app}} to protect passwords and sensitive data.',
    'notify.snapshotFailed': 'Could not capture the active window. Try again in a moment.',
    'pane.openLinkNewTab': 'Open link in new tab',
    'pane.copyLinkAddress': 'Copy link address',
    'pane.copyImage': 'Copy image',
    'pane.copyImageAddress': 'Copy image address',
    'pane.cut': 'Cut',
    'pane.copy': 'Copy',
    'pane.paste': 'Paste',
    'pane.selectAll': 'Select all',
    'pane.back': 'Back',
    'pane.forward': 'Forward',
    'pane.reload': 'Reload',
    'pane.copyAddress': 'Copy address',
    'pane.inspect': 'Inspect',
    'memo.hint': 'Click or ↑↓←→ navigate · Shift+Click multi · A Annotate · G Grab · D Draw · Esc Done',
    'memo.grabHint': 'Grab: click or Enter to attach element · ↑↓←→ navigate · Shift+Click multi · Esc Done',
    'memo.placeholder': 'Describe what to change',
    'memo.keysHint': 'Enter Save · Shift+Enter New line · Esc Cancel',
    'memo.save': 'Save',
  },
  ko: {
    'menu.view': '보기',
    'menu.reload': '새로고침',
    'menu.devTools': '개발자 도구',
    'menu.quickAsk': '빠른 입력',
    'menu.quickAskTaken': '빠른 입력 (다른 앱이 단축키 사용 중)',
    'menu.quickVoiceAsk': '말로 빠른 입력',
    'menu.quickVoiceAskTaken': '말로 빠른 입력 (다른 앱이 단축키 사용 중)',
    'menu.quickSnapshot': '현재 창 캡처해서 묻기',
    'menu.quickSnapshotTaken': '현재 창 캡처 (다른 앱이 단축키 사용 중)',
    'menu.computers': '컴퓨터',
    'menu.toggleRemote': '원격 화면 전환',
    'remote.badgeNormal': '원격',
    'remote.badgeCapture': '키 고정',
    'remote.kbWinShort': 'Win',
    'remote.kbMacShort': 'Mac',
    'remote.kbWinLabel': 'Windows',
    'remote.kbMacLabel': 'Mac',
    'remote.kbModeTitle': '키보드 방식',
    'remote.kbModeTooltip': 'Windows / Mac 키보드 습관에 맞춰 전환합니다',
    'remote.kbSummaryWinToMacAsWin': 'Ctrl+C/V → ⌘C/V · 오른쪽 Alt 한/영',
    'remote.kbSummaryWinToMacAsMac': 'Win+C/V → ⌘C/V · Ctrl+Space 한/영',
    'remote.kbSummaryMacToWinAsMac': '⌘C/V → Ctrl+C/V · ⌃Space · 오른쪽 ⌥ 한/영',
    'remote.kbSummaryMacToWinAsWin': 'Ctrl+C/V 그대로 · 오른쪽 ⌥ 한/영',
    'remote.hangulBtn': '한/영',
    'remote.hangulTooltip': '원격 컴퓨터 한/영 전환 (한/영 키 · 오른쪽 Alt · {{key}})',
    'remote.hangulRelayTitle': '오른쪽 Alt 한/영 전환',
    'remote.hangulRelayDesc': '오른쪽 Alt/Option을 원격 한/영 키로 바로 씁니다.',
    'remote.captureOn': '키 고정 ON',
    'remote.captureOff': '키 고정',
    'remote.captureTooltip': '바깥 단축키(Alt+Space, 창 닫기 등)를 원격으로 보냅니다 ({{key}})',
    'remote.returnNaru': '나루로',
    'remote.returnTooltip': '원격을 유지한 채 나루 메인 창으로 돌아갑니다 ({{key}})',
    'remote.guideTooltip': '단축키 · 키보드 안내 ({{key}})',
    'remote.endRemote': '끝내기',
    'remote.endTooltip': '원격 창을 닫습니다',
    'remote.bannerNormal': '{{name}} · {{returnKey}} 나루로 · {{captureKey}} 키 고정 · {{guideKey}} 안내',
    'remote.bannerCaptureOn': '키 고정 ON — 바깥 단축키가 원격으로 넘어갑니다 · {{captureKey}} 해제',
    'remote.bannerCaptureOff': '키 고정 OFF — 내 컴퓨터 단축키가 평소처럼 동작합니다',
    'remote.bannerKbWindows': 'Windows 키 방식 — {{summary}}',
    'remote.bannerKbMac': 'Mac 키 방식 — {{summary}}',
    'remote.bannerFullscreen': '전체화면 · 화면 맨 위에 마우스를 올리거나 {{returnKey}}로 나루로 돌아가요',
    'remote.guideTitle': '원격 안내',
    'remote.modeOnTitle': '키 고정',
    'remote.modeOnDesc': '바깥 단축키가 원격 컴퓨터로 바로 넘어갑니다.',
    'remote.modeOffTitle': '키 고정',
    'remote.modeOffDesc': 'Alt+Space·창 닫기 등을 원격으로 넘깁니다.',
    'remote.shortcutsHeading': '단축키',
    'remote.shortcutReturnName': '나루 ↔ 원격 왕복',
    'remote.shortcutCaptureName': '키 고정 켜기/끄기',
    'remote.shortcutHangulName': '원격 한/영 전환',
    'remote.shortcutGuideName': '안내 창 열기/닫기',
    'remote.typingHeading': '입력 안내',
    'remote.tipHangulWin': '한/영: 한/영 키 · 오른쪽 Alt · {{key}} · [한/영]. 내 PC는 영문으로 두세요.',
    'remote.tipHangulMac': '한/영: 오른쪽 Option · 한/영 키 · {{key}} · Ctrl+Space. 내 Mac은 영문으로 두세요.',
    'remote.tipHangulWinToMacAsWin': '한/영: Windows 한/영 키 · 오른쪽 Alt · {{key}} · [한/영]. 내 PC는 영문으로 두세요.',
    'remote.tipHangulWinToMacAsMac': '한/영: Ctrl+Space(Mac 기본) · 한/영 키 · {{key}} · [한/영]. 내 PC는 영문으로 두세요.',
    'remote.tipHangulMacToWinAsMac': '한/영: ⌃Space · 오른쪽 ⌥ · {{key}} · [한/영]. 내 Mac은 영문으로 두세요.',
    'remote.tipHangulMacToWinAsWin': '한/영: 오른쪽 ⌥(Option) · 한/영 키 · {{key}} · [한/영]. 내 Mac은 영문으로 두세요.',
    'remote.tipHangulGeneric': '한/영: 한/영 키 · 오른쪽 Alt/Option · {{key}} · [한/영]. 내 기기는 영문으로 두세요.',
    'remote.tipCopyWinToMacAsWin': '복붙: Ctrl+C / V가 Mac의 ⌘C / V로 동작해요.',
    'remote.tipCopyWinToMacAsMac': '복붙: Win+C / V가 Mac의 ⌘C / V, Ctrl은 Mac의 ⌃로 동작해요.',
    'remote.tipCopyMacToWinAsMac': '복붙: ⌘C / V가 Windows의 Ctrl+C / V로 동작해요.',
    'remote.tipCopyMacToWinAsWin': '복붙: Ctrl+C / V가 Windows의 Ctrl+C / V로 동작해요.',
    'remote.tipCopySame': '복붙: 평소 쓰던 단축키 그대로 클립보드가 이어져요.',
    'remote.tipFullscreen': '전체화면 탈출: 화면 맨 위에 마우스를 올리거나 Esc를 길게 누르세요.',
    'remote.limitNoteMac': 'Cmd+Tab과 Spotlight는 항상 내 Mac에서 동작합니다. 다른 창으로 나가면 키 고정은 자동 해제됩니다.',
    'remote.limitNoteWin': 'Ctrl+Alt+Del과 Win+L은 항상 내 PC에서 동작합니다. 원격 Alt+Tab은 전체화면 + 키 고정에서 쓸 수 있어요.',
    'host.rename': '이름 바꾸기',
    'host.moveUp': '위로 옮기기',
    'host.moveDown': '아래로 옮기기',
    'host.reload': '새로고침',
    'host.remove': '지우기',
    'host.hubDefault': '허브',
    'host.removeHubUnreachable': '{{hub}}에 닿지 않아 지우지 못했어요. 허브가 켜져 있는지 확인해 주세요.',
    'host.reconnectTsNet': 'ts.net 주소로 다시 열기',
    'frame.coverTitle': '{{name}} 컴퓨터가 대답하지 않아요',
    'frame.coverBody': '꺼져 있거나 다시 켜지는 중일 수 있어요. 대답하면 나루가 저절로 다시 열어요.',
    'frame.coverRetry': '다시 시도',
    'frame.coverOthers': '다른 컴퓨터로 가기',
    'frame.renameTitle': '{{name}} 이름 바꾸기',
    'frame.renameBody': '컴퓨터 단추와 흐름 지도에 쓰는 한 글자예요. 비우면 기본으로 돌아가요.',
    'frame.renameCancel': '취소',
    'frame.renameSave': '저장',
    'frame.renameGone': '그 컴퓨터가 목록에 없어요.',
    'frame.renameOne': '한 글자만 쓸 수 있어요.',
    'frame.renameHubOff': '{{hub}}에 로그인하지 못했어요. 켜져 있는지 확인해 주세요.',
    'frame.renameNotSaved': '{{hub}}에 저장되지 않았어요. 켜져 있고 최신인지 확인해 주세요.',
    'notify.quickAskTaken': '{{accelerator}}을(를) 다른 앱(ChatGPT 등)이 쓰고 있어 빠른 입력 단축키를 못 켰어요. 그 앱의 단축키를 끄고 naru를 다시 여세요.',
    'notify.quickSnapshotTaken': '{{accelerator}}을(를) 다른 앱이 쓰고 있어 창 캡처 단축키를 못 켰어요.',
    'notify.snapshotNeedOtherApp': '다른 앱 화면을 보고 있을 때 {{accelerator}}을(를) 눌러 주세요.',
    'notify.snapshotPermissionDenied': '창 캡처에는 화면 기록 권한이 필요해요. 시스템 설정 › 개인정보 보호 및 보안 › 화면 기록에서 naru를 허용해 주세요(업데이트 뒤 권한이 풀렸다면 다시 켜 주세요).',
    'notify.snapshotSensitiveBlocked': '비밀번호 보호를 위해 {{app}} 화면은 캡처하지 않았어요.',
    'notify.snapshotFailed': '현재 창을 캡처하지 못했어요. 잠시 뒤 다시 시도해 주세요.',
    'pane.openLinkNewTab': '새 탭에서 링크 열기',
    'pane.copyLinkAddress': '링크 주소 복사',
    'pane.copyImage': '이미지 복사',
    'pane.copyImageAddress': '이미지 주소 복사',
    'pane.cut': '잘라내기',
    'pane.copy': '복사',
    'pane.paste': '붙여넣기',
    'pane.selectAll': '모두 선택',
    'pane.back': '뒤로',
    'pane.forward': '앞으로',
    'pane.reload': '새로고침',
    'pane.copyAddress': '주소 복사',
    'pane.inspect': '검사',
    'memo.hint': '클릭·↑↓←→ 탐색 · Shift+클릭 다중 · A 주석 · G 가져오기 · D 그리기 · Esc 끝내기',
    'memo.grabHint': '가져오기: 클릭·Enter로 바로 첨부 · ↑↓←→ 탐색 · Shift+클릭 다중 · Esc 끝내기',
    'memo.placeholder': '무엇을 어떻게 바꿀지 적어 주세요',
    'memo.keysHint': 'Enter 저장 · Shift+Enter 줄바꿈 · Esc 취소',
    'memo.save': '저장',
  },
};

export function normalizeLanguage(tag, fallback = 'en') {
  if (typeof tag !== 'string') return fallback;
  const cleaned = tag.trim().replace(/_/g, '-').toLowerCase();
  if (!cleaned) return fallback;
  if (STRINGS[cleaned]) return cleaned;
  const base = cleaned.split('-')[0];
  if (STRINGS[base]) return base;
  return fallback;
}

export function detectLanguage(preferred = [], fallback = 'en') {
  for (const tag of preferred) {
    const cleaned = typeof tag === 'string' ? tag.trim().replace(/_/g, '-').toLowerCase() : '';
    if (!cleaned) continue;
    if (STRINGS[cleaned]) return cleaned;
    const base = cleaned.split('-')[0];
    if (STRINGS[base]) return base;
  }
  return fallback;
}

export function tr(lang, key, vars = {}) {
  const code = normalizeLanguage(lang);
  const template = STRINGS[code]?.[key] ?? STRINGS.en[key] ?? key;
  return String(template).replace(/\{\{(\w+)\}\}/g, (_, name) => (vars[name] !== undefined ? String(vars[name]) : ''));
}

export function memoUiStrings(lang) {
  return {
    hint: tr(lang, 'memo.hint'),
    grabHint: tr(lang, 'memo.grabHint'),
    placeholder: tr(lang, 'memo.placeholder'),
    keysHint: tr(lang, 'memo.keysHint'),
    save: tr(lang, 'memo.save'),
  };
}

const langFile = (userData) => path.join(userData, 'language.json');

export async function loadSavedLanguage(userData, systemLanguages = []) {
  try {
    const parsed = JSON.parse(await fs.readFile(langFile(userData), 'utf8'));
    if (parsed && typeof parsed.language === 'string') return normalizeLanguage(parsed.language);
  } catch { /* first run */ }
  return detectLanguage(systemLanguages, 'en');
}

export async function saveLanguage(userData, lang) {
  const normalized = normalizeLanguage(lang);
  await fs.mkdir(userData, { recursive: true });
  await fs.writeFile(langFile(userData), `${JSON.stringify({ language: normalized })}\n`, 'utf8');
  return normalized;
}
