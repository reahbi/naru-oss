import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export const BROWSER_LOGIN_PLUGIN_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'plugin');
export const BROWSER_LOGIN_SKILL_FILE = path.join(BROWSER_LOGIN_PLUGIN_DIR, 'skills', 'browser-login', 'SKILL.md');

/** With Aside on this computer: concise stub pointing to the modular skill + mandatory secret rule. */
export const BROWSER_LOGIN_INSTRUCTIONS_CLAUDE = 'Browser login/2FA/CAPTCHA (Aside or Chrome): use the naru-browser-login:browser-login skill (Aside saved logins first, else request_browser_login). Never ask the user for a password, code, or secret in chat.';
export const BROWSER_LOGIN_INSTRUCTIONS = `Browser login/2FA/CAPTCHA (Aside or Chrome): read ${BROWSER_LOGIN_SKILL_FILE} and follow it (Aside saved logins first, else request_browser_login). Never ask the user for a password, code, or secret in chat.`;

/** naru-kit §4.4: without Aside, a login in naru's browser goes straight to the user. */
export const BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE_CLAUDE = 'Browser login/2FA/CAPTCHA: use the naru-browser-login:browser-login skill (request_browser_login with browser "chrome"). Never ask the user for a password, code, or secret in chat.';
export const BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE = `Browser login/2FA/CAPTCHA: read ${BROWSER_LOGIN_SKILL_FILE} and follow Case B (request_browser_login with browser "chrome"). Never ask the user for a password, code, or secret in chat.`;

/** The login handoff instructions for this turn; null when no browser can be handed over (no Aside, no naru browser). */
export function browserLoginInstructions(options: { aside: boolean; chrome: boolean; isClaude?: boolean }): string | null {
  if (options.aside) return options.isClaude ? BROWSER_LOGIN_INSTRUCTIONS_CLAUDE : BROWSER_LOGIN_INSTRUCTIONS;
  if (options.chrome) return options.isClaude ? BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE_CLAUDE : BROWSER_LOGIN_INSTRUCTIONS_NO_ASIDE;
  return null;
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
  /** The verified tab ID. Unresolved or unpreserved requests must not publish a card. */
  resolveTab?: (browser: 'aside' | 'chrome', hint: string, openerTab?: string, sessionId?: string) => Promise<string | null>;
};

export type BrowserLoginArgs = {
  browser?: 'aside' | 'chrome';
  tab?: string;
  openerTab?: string;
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
      ? 'Hand a browser tab (Aside after saved-login failed, or naru Chrome) to the user for login/2FA/CAPTCHA. '
      : 'Hand a naru browser tab to the user for login/2FA/CAPTCHA. ')
      + 'Shows a live login card and notifies the user; end your turn immediately after calling.',
    {
      browser: z.enum(['aside', 'chrome']).optional().describe(aside ? '"aside" (default) or "chrome"' : '"chrome" (default)'),
      tab: z.string().max(2000).optional().describe('Exact targetId from listBrowserTabs(), naru tabId, or a unique open URL. Prefer the full ID.'),
      openerTab: z.string().min(1).max(64).optional().describe('For an Aside verification popup, the exact targetId of the tab that opened it. Keep both open.'),
      site: z.string().min(1).max(120).describe('Short site name, e.g. 쿠팡 or github.com'),
      why: z.string().min(1).max(240).describe('no_saved_login | login_failed | two_factor | captcha | not_logged_in | other: <reason>'),
      tried: z.string().max(300).optional().describe('One-line summary of what was tried'),
      reason: z.string().max(300).optional().describe('Why this task needs the login'),
    },
    async (args) => {
      try {
        const input = args as BrowserLoginArgs;
        const sessionId = context.sessionId();
        if (!sessionId || !context.resolveTab) return text(requestBrowserLogin(input, context));
        const browser = input.browser ?? defaultLoginBrowser(context);
        if (browser === 'aside' && context.asideAvailable?.() === false) return fail(tr(resolveOwnerLanguage(), 'browser.loginNoAside'));
        const tab = await context.resolveTab(browser, input.tab ?? '', input.openerTab, sessionId).catch(() => null);
        if (!tab) return fail('No login card was sent. Check the open tabs again. For Aside copy the full targetId from listBrowserTabs(), and supply openerTab for a popup. For naru Chrome use the standalone session tabId. Retry with the verified IDs only.');
        return text(requestBrowserLogin({ ...input, tab }, context));
      } catch (error) {
        return fail((error as Error)?.message || String(error));
      }
    },
  );
}
