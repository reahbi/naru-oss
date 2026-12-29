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
    'remote.badgeCapture': 'Remote · Keys Locked',
    'remote.hangulBtn': 'IME',
    'remote.hangulTooltip': 'Switch remote input language (Hangul key · Right Alt · {{key}})',
    'remote.hangulRelayTitle': 'Auto-relay Right Alt as input switch',
    'remote.hangulRelayDesc': 'Automatically turns Right Alt / Option and the Hangul key into a native input switch on both Mac and Windows.',
    'remote.captureOn': 'Key Lock ON',
    'remote.captureOff': 'Key Lock',
    'remote.captureTooltip': 'Block outside shortcuts (Alt+Space, close window, etc.) and send them to the remote computer ({{key}})',
    'remote.returnNaru': 'Back to naru',
    'remote.returnTooltip': 'Return to the main naru window while keeping remote open ({{key}})',
    'remote.guideTooltip': 'Shortcuts & remote guide ({{key}})',
    'remote.endRemote': 'End',
    'remote.endTooltip': 'Close the remote screen and return to naru',
    'remote.bannerNormal': 'Remote: {{name}} · {{returnKey}} Back to naru · {{captureKey}} Key Lock · {{guideKey}} Guide',
    'remote.bannerCaptureOn': 'Key Lock ON — outside shortcuts go to the remote computer · {{captureKey}} to unlock, {{returnKey}} for naru',
    'remote.bannerCaptureOff': 'Key Lock OFF — local naru shortcuts and app switching work as usual',
    'remote.bannerFullscreen': 'Full screen · Move pointer to top edge or press {{returnKey}} to return to naru',
    'remote.guideTitle': 'Remote Screen Guide',
    'remote.modeOnTitle': 'Key Lock ON (Outside shortcuts blocked)',
    'remote.modeOnDesc': 'naru quick ask (Alt+Space), close window, and app shortcuts go straight to the remote computer. Full screen captures system keys too.',
    'remote.modeOffTitle': 'Key Lock OFF (Normal mode)',
    'remote.modeOffDesc': 'Local app switching and naru global shortcuts work as usual. Turn this on when you want system shortcuts sent to the remote computer.',
    'remote.shortcutsHeading': 'Core Shortcuts (Always Active)',
    'remote.shortcutReturnName': 'Switch naru ↔ Remote',
    'remote.shortcutReturnDesc': 'Return to naru from remote, or press again in naru to jump back to this screen.',
    'remote.shortcutCaptureName': 'Toggle Key Lock',
    'remote.shortcutCaptureDesc': 'Stop local naru and window shortcuts from firing so keys go straight to the remote computer.',
    'remote.shortcutHangulName': 'Switch Remote Input Language',
    'remote.shortcutHangulDesc': 'Toggle Korean/English on the remote Mac or Windows PC from any keyboard.',
    'remote.shortcutGuideName': 'Show / Hide This Guide',
    'remote.shortcutGuideDesc': 'Open or close this cheat sheet at any time.',
    'remote.typingHeading': 'Typing & Controls',
    'remote.tipHangulWin': 'Input language: use the Hangul key, Right Alt, {{key}}, or the top [IME] button to switch on the remote Windows PC. Keep your local device in English.',
    'remote.tipHangulWinFromMac': 'Input language: press Right Option (or a Windows keyboard Hangul key, {{key}}, or [IME]) to switch on the remote Windows PC. Keep your Mac in English.',
    'remote.tipHangulMac': 'Input language: press Right Alt/Option, the Hangul key, {{key}}, or Ctrl+Space to switch on the remote Mac. Keep your local device in English.',
    'remote.tipHangulMacFromWin': 'Input language: use your usual Windows Hangul key (Right Alt included), {{key}}, or the top [IME] button to switch on the remote Mac. Keep your local PC in English.',
    'remote.tipHangulGeneric': 'Input language: use the Hangul key, Right Alt/Option, {{key}}, or the top [IME] button, and keep your local device in English.',
    'remote.tipCopyMacToWin': 'Copy & paste: use Ctrl+C / V (or Cmd+C / V) — clipboard syncs across both computers.',
    'remote.tipCopyWinToMac': 'Copy & paste: use Win+C / V or Ctrl+C / V — clipboard syncs across both computers.',
    'remote.tipCopySame': 'Copy & paste: use your usual copy/paste shortcut to share the clipboard.',
    'remote.tipFullscreen': 'Exit full screen: move your pointer to the top edge to reveal the bar, or hold Esc.',
    'remote.limitNoteMac': 'Note: macOS always keeps Cmd+Tab and Spotlight (Cmd+Space) local. Leaving this window automatically releases Key Lock.',
    'remote.limitNoteWin': 'Note: Windows always keeps Ctrl+Alt+Del and Win+L local. To send Alt+Tab to the remote PC, turn on Key Lock in full screen.',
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
    'remote.badgeNormal': '원격 중',
    'remote.badgeCapture': '원격 중 · 키 고정',
    'remote.hangulBtn': '한/영',
    'remote.hangulTooltip': '원격 컴퓨터 한/영 전환 (한/영 키 · 오른쪽 Alt · {{key}})',
    'remote.hangulRelayTitle': '한/영 키 자동 중계',
    'remote.hangulRelayDesc': '오른쪽 Alt/Option과 Windows 한/영 키를 Mac·Windows 양쪽의 한/영 전환으로 자동 변환합니다.',
    'remote.captureOn': '키 고정 ON',
    'remote.captureOff': '키 고정',
    'remote.captureTooltip': '바깥 단축키(Alt+Space, 창 닫기 등)를 막고 원격 컴퓨터로 보냅니다 ({{key}})',
    'remote.returnNaru': '나루로',
    'remote.returnTooltip': '원격은 유지한 채 나루 메인 창으로 돌아갑니다 ({{key}})',
    'remote.guideTooltip': '단축키 및 원격 사용 안내 ({{key}})',
    'remote.endRemote': '끝내기',
    'remote.endTooltip': '원격 창을 닫고 나루로 돌아갑니다',
    'remote.bannerNormal': '{{name}} 원격 화면이에요 · {{returnKey}} 나루로 · {{captureKey}} 바깥 단축키 차단 · {{guideKey}} 안내',
    'remote.bannerCaptureOn': '키 고정 ON — 바깥 단축키가 원격으로 넘어갑니다 · {{captureKey}} 해제 · {{returnKey}} 나루로',
    'remote.bannerCaptureOff': '키 고정 OFF — 나루 단축키와 내 컴퓨터 전환이 평소처럼 동작합니다',
    'remote.bannerFullscreen': '전체화면이에요 · 화면 맨 위에 마우스를 올리거나 {{returnKey}}로 나루에 돌아갈 수 있어요',
    'remote.guideTitle': '원격 화면 안내',
    'remote.modeOnTitle': '키 고정 켜짐 (바깥 단축키 차단)',
    'remote.modeOnDesc': '나루 빠른 입력(Alt+Space), 창 닫기 같은 바깥 단축키가 내 컴퓨터에 먹지 않고 원격으로 넘어갑니다. 전체화면에서는 시스템 키도 잡습니다.',
    'remote.modeOffTitle': '키 고정 꺼짐 (일반 모드)',
    'remote.modeOffDesc': '내 컴퓨터의 앱 전환과 나루 전역 단축키가 평소처럼 동작합니다. 원격 안에서 시스템 단축키를 쓰려면 켜 주세요.',
    'remote.shortcutsHeading': '핵심 단축키 (언제든 동작)',
    'remote.shortcutReturnName': '나루 ↔ 원격 왕복',
    'remote.shortcutReturnDesc': '원격에서는 나루로 돌아가고, 나루에서 다시 누르면 방금 보던 원격 창으로 옵니다.',
    'remote.shortcutCaptureName': '바깥 단축키 차단 켜기/끄기',
    'remote.shortcutCaptureDesc': '나루 단축키와 창 닫기 키가 내 컴퓨터에 먹지 않도록 원격으로 고정합니다.',
    'remote.shortcutHangulName': '원격 한/영 전환',
    'remote.shortcutHangulDesc': '어느 키보드에서든 원격 Mac·Windows의 한/영을 바로 바꿉니다.',
    'remote.shortcutGuideName': '이 안내 창 열기/닫기',
    'remote.shortcutGuideDesc': '단축키와 한/영 전환 팁을 언제든 다시 볼 수 있습니다.',
    'remote.typingHeading': '이 컴퓨터 입력 팁',
    'remote.tipHangulWin': '한/영 전환: 기존 한/영 키(오른쪽 Alt 포함)나 {{key}}, 상단 [한/영]으로 원격 Windows의 한/영을 바로 바꿀 수 있어요. 내 기기는 영문으로 두세요.',
    'remote.tipHangulWinFromMac': '한/영 전환: 오른쪽 Option(또는 Windows 키보드 한/영 키 · {{key}} · 상단 [한/영])으로 원격 Windows의 한/영을 바로 바꿀 수 있어요. 내 Mac은 영문으로 두세요.',
    'remote.tipHangulMac': '한/영 전환: 오른쪽 Option(또는 한/영 키 · {{key}} · Ctrl+Space)으로 원격 Mac의 한/영을 바꿀 수 있어요. 내 기기는 영문으로 두세요.',
    'remote.tipHangulMacFromWin': '한/영 전환: 기존 Windows 한/영 키(오른쪽 Alt 포함)나 {{key}}, 상단 [한/영]으로 원격 Mac의 한/영을 바로 바꿀 수 있어요. 내 PC는 영문으로 두세요.',
    'remote.tipHangulGeneric': '한/영 전환: 한/영 키, 오른쪽 Alt/Option, {{key}} 또는 상단 [한/영]으로 바꾸고, 내 기기는 영문으로 두세요.',
    'remote.tipCopyMacToWin': '복사·붙여넣기: 원격 Windows에서는 Ctrl+C / V(또는 Cmd+C / V)로 클립보드가 이어집니다.',
    'remote.tipCopyWinToMac': '복사·붙여넣기: 원격 Mac에서는 Win+C / V 또는 Ctrl+C / V를 사용할 수 있습니다.',
    'remote.tipCopySame': '복사·붙여넣기: 평소 쓰던 복사·붙여넣기 단축키로 클립보드가 이어집니다.',
    'remote.tipFullscreen': '전체화면 탈출: 마우스를 화면 맨 위 가장자리에 올리면 상단 막대가 내려오고, Esc를 길게 눌러도 빠져나옵니다.',
    'remote.limitNoteMac': '참고: macOS 보안 정책상 Cmd+Tab과 Spotlight(Cmd+Space)는 항상 내 Mac에서 동작합니다. 다른 창으로 나가면 키 고정은 자동으로 풀립니다.',
    'remote.limitNoteWin': '참고: Windows의 Ctrl+Alt+Del과 Win+L은 항상 내 PC에서 동작합니다. 원격 안에서 Alt+Tab까지 쓰려면 전체화면에서 키 고정을 켜 주세요.',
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
