// naru desktop (one-settings, docs/specs/one-settings.md): stamps this app's id
// on the screen's settings requests. Every computer's screen keeps its settings
// on the hub; an app that chose "이 앱만 따로" gets its own copy there, and
// this stamp is how the hub tells the apps apart — the same stamp whichever
// computer the app is showing. Only naru's own computers get it.
export const PREFS_URL_PATTERNS = ['*://*/api/user/preferences', '*://*/api/user/preferences/*'];

export function isPrefsUrl(url, allowedOrigins) {
  try {
    const parsed = new URL(url);
    return /^\/api\/user\/preferences(\/|$)/.test(parsed.pathname) && allowedOrigins().has(parsed.origin);
  } catch {
    return false;
  }
}

export function installPrefsIdentity(ses, { appId, appName, allowedOrigins }) {
  ses.webRequest.onBeforeSendHeaders({ urls: PREFS_URL_PATTERNS }, (details, callback) => {
    if (!isPrefsUrl(details.url, allowedOrigins)) {
      callback({ requestHeaders: details.requestHeaders });
      return;
    }
    callback({
      requestHeaders: {
        ...details.requestHeaders,
        'X-Naru-App-Id': appId,
        'X-Naru-App-Name': encodeURIComponent(String(appName() || 'naru')),
      },
    });
  });
}
