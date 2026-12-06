import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { BROWSER_SETTINGS_PLACE } from '@/modules/browser-use/index.js';

import { resolveOwnerLanguage } from '@/modules/user/user-language.js';
import { tr } from '@/shared/i18n/index.js';
import { createHandoff, type HandoffView } from './browser-login.service.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.4): Claude asks the user to log in
 * for it. The tool records the request, notifies the user (card, desktop, web
 * push / phone), and returns at once: Claude ends its turn, and the user's
 * 다 했어요 later sends a message into the session that continues the work.
 * No approval — it only writes naru's own table.
 */
export const BROWSER_LOGIN_TOOL = 'mcp__naru__request_browser_login';

/** With Aside on this computer: Aside's saved logins first, then the user. */
export const BROWSER_LOGIN_INSTRUCTIONS = [
  'naru browser login: when a browser task in Aside reaches a login, two-factor or CAPTCHA screen, first check whether you are already logged in (reload, or look at another tab of that site).',
  'If not, hand it to Aside first: call Aside\'s exec tool asking it to log in to that site using only logins saved in its vault or connected password managers (never guess, never type credentials shown on the page),',
  'and to end its answer with exactly one line: `LOGIN_RESULT: ok | already | no_saved_login | login_failed | two_factor | captcha | other: <one line>`.',
  'If the result is ok or already, carry on and tell the user in one line (e.g. "Aside가 저장된 계정으로 쿠팡에 로그인했어요").',
  'Otherwise call request_browser_login with browser, tab (the Aside targetId, or part of the tab URL), site (a short name such as 쿠팡), why (the LOGIN_RESULT word), tried (one line) and reason (why the task needs the login), then end your turn right away.',
  'Never ask the user for a password, code or other secret in the chat. Do not touch that tab while the login is handed to the user.',
  'When the user says the login is done, first check that the page is really logged in, then continue. In the same conversation, do not hand a site to Aside again after it failed there or after the user logged in for you.',
  'While solving a CAPTCHA, do not reload the page or switch tabs.',
].join(' ');

/** naru-kit §4.4: without Aside, a login in naru's browser goes straight to the user. */
export const BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE = [
  'naru browser login: when a page in naru\'s browser (the mcp__naru__browser_* tools) reaches a login, two-factor or CAPTCHA screen, first check whether you are already logged in (reload, or look at another tab of that site).',
  'If not, call request_browser_login with browser "chrome", tab (the session\'s tabId, or part of the tab URL), site (a short name such as 쿠팡), why (not_logged_in, two_factor, captcha, or "other: <one line>"), tried (one line) and reason (why the task needs the login), then end your turn right away.',
  'Never ask the user for a password, code or other secret in the chat, and never type credentials you see on a page. Do not touch that tab while the login is handed to the user.',
  'When the user says the login is done, first check that the page is really logged in, then continue.',
  'While solving a CAPTCHA, do not reload the page or switch tabs.',
].join(' ');

/** The login handoff instructions for this turn; null when no browser can be handed over (no Aside, no naru browser). */
export function browserLoginInstructions(options: { aside: boolean; chrome: boolean }): string | null {
  if (options.aside) return BROWSER_LOGIN_INSTRUCTIONS;
  return options.chrome ? BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE : null;
}

export type BrowserLoginToolContext = {
  /** The app session id; read at call time (a new session gets its id mid-turn). */
  sessionId: () => string | null;
  userId: number | null;
  /** The turn's own settings, so the follow-up turn runs the same way. */
  runOptions?: Record<string, unknown>;
  /**
   * naru Chrome can be handed over: switched on here (설정 › 플러그인 › 브라우저), or the
   * desktop app lends this conversation its browser pane. Without it only Aside can.
   */
  chromeEnabled?: () => boolean;
  /** Aside is on this computer (naru-kit §4.4). Unset counts as yes; without it `browser` defaults to "chrome". */
  asideAvailable?: () => boolean;
  /** The tab hint as "<tab id> <page URL>" when the tab can be found; null otherwise. */
  resolveTab?: (browser: 'aside' | 'chrome', hint: string) => Promise<string | null>;
};

export type BrowserLoginArgs = {
  browser?: 'aside' | 'chrome';
  tab?: string;
  site: string;
  why: string;
  tried?: string;
  reason?: string;
};

export type BrowserLoginToolResult = HandoffView & { requested: true; message: string };

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }] });
const fail = (message: string) => ({ ...text(message), isError: true });

export function requestBrowserLogin(args: BrowserLoginArgs, context: BrowserLoginToolContext): BrowserLoginToolResult {
  const lang = resolveOwnerLanguage();
  const sessionId = context.sessionId();
  if (!sessionId) throw new Error(tr(lang, 'browser.loginNoSession'));
  const aside = context.asideAvailable?.() ?? true;
  const browser = args.browser ?? defaultLoginBrowser(context);
  if (browser !== 'aside' && browser !== 'chrome') throw new Error(tr(lang, 'browser.loginBadBrowser'));
  if (browser === 'aside' && !aside) throw new Error(tr(lang, 'browser.loginNoAside'));
  if (browser === 'chrome' && !context.chromeEnabled?.()) throw new Error(tr(lang, 'browser.loginChromeOff', { place: tr(lang, 'browser.settingsPlace') }));
  const view = createHandoff({
    sessionId,
    userId: context.userId,
    browser,
    tab: args.tab ?? null,
    site: args.site,
    why: args.why,
    tried: args.tried ?? null,
    reason: args.reason ?? null,
    runOptions: context.runOptions,
  });
  return {
    ...view,
    requested: true,
    message: 'Asked the user to log in on that tab themselves. End this turn now and do not touch that tab. '
      + 'When they finish, a new message arrives in this conversation; check the page is logged in before you continue.',
  };
}

/** "aside" where Aside is installed (the owner's setup), else naru's own browser. */
export function defaultLoginBrowser(context: Pick<BrowserLoginToolContext, 'asideAvailable'>): 'aside' | 'chrome' {
  return (context.asideAvailable?.() ?? true) ? 'aside' : 'chrome';
}

export function createRequestBrowserLoginTool(context: BrowserLoginToolContext) {
  const aside = context.asideAvailable?.() ?? true;
  return tool(
    'request_browser_login',
    (aside
      ? 'Ask the user to log in to a site in the browser tab you are using — Aside (after Aside could not log in by itself) or naru Chrome (the mcp__naru__browser_* tools). '
      : 'Ask the user to log in to a site in the naru browser tab you are using (the mcp__naru__browser_* tools). ')
      + 'Shows a card and notifies the user on their phone and desktop; they open the tab live from naru and log in. Returns at once — end your turn after calling it.',
    {
      browser: z.enum(['aside', 'chrome']).optional().describe(aside
        ? 'The browser the tab is in: "aside" (default) or "chrome" for naru Chrome'
        : 'The browser the tab is in: "chrome" (default, naru\'s browser); Aside is not installed on this computer'),
      tab: z.string().max(2000).optional().describe('Aside targetId or naru Chrome tabId of the tab, or its page URL; omit for the active tab'),
      site: z.string().min(1).max(120).describe('Short site name the user recognises, e.g. 쿠팡 or github.com'),
      why: z.string().min(1).max(240).describe('The LOGIN_RESULT word: no_saved_login, login_failed, two_factor, captcha, or "other: <one line>"; for naru Chrome usually not_logged_in'),
      tried: z.string().max(300).optional().describe('What you or Aside tried, one line'),
      reason: z.string().max(300).optional().describe('Why the task needs this login, one line'),
    },
    async (args) => {
      try {
        const input = args as BrowserLoginArgs;
        // Remember the page address with the tab: Claude's own Aside tab can close before
        // the user opens it, and the same page can then be opened again (browser-live).
        const resolved = input.tab && context.resolveTab ? await context.resolveTab(input.browser ?? defaultLoginBrowser(context), input.tab).catch(() => null) : null;
        return text(requestBrowserLogin(resolved ? { ...input, tab: resolved } : input, context));
      } catch (error) {
        return fail((error as Error)?.message || String(error));
      }
    },
  );
}
