import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { browserUseService } from './browser-use.service.js';

/**
 * naru (M13, docs/specs/browser-login.md §6.3): the browser tools on naru's own
 * in-process SDK MCP server (`mcp__naru__browser_*`), added to a turn only while
 * Settings > Browser is on. They replace the user-scope `naru-browser` stdio
 * server, which reached every Claude on the computer (terminal, claude-slack) and
 * called back into this server over HTTP with a bearer token.
 *
 * Same tools and arguments as upstream's stdio server (browser-use-mcp.ts,
 * #1704 upload included). Screenshots come back as MCP image blocks and never as
 * a data URL inside the JSON text (#1618) — that string cost ~26k tokens a call.
 */

export const BROWSER_TOOL_PREFIX = 'mcp__naru__browser_';

const SESSION_USE = 'Start with browser_create_session, then pass its sessionId to the other tools; use browser_snapshot or browser_take_screenshot to see the page, and close sessions you are done with.';
const SIDE_VIEW_TABS = 'The user can also open pages themselves in the side view next to this chat; those tabs belong to this conversation: find them with browser_list_sessions and read them with browser_snapshot (do not create a new session to see them).';

/** With Aside on this computer (the owner's setup): naru Chrome is the test browser, web work goes to Aside. */
export const BROWSER_TOOL_INSTRUCTIONS = [
  'naru Chrome: the mcp__naru__browser_* tools drive naru\'s own Chrome on this computer (its own profile, which keeps logins between sessions).',
  'It is the user\'s test browser: use it only when the user asks for it (a test browser, "open localhost", naru Chrome) or to read a page they opened in the side view; for other web work use the other tools, such as Aside.',
  SESSION_USE,
  SIDE_VIEW_TABS,
  'If a page there needs a login you are not in, do not hand it to Aside (it is a different browser): call request_browser_login with browser "chrome", tab = the session\'s tabId, why "not_logged_in" (or two_factor / captcha), then end your turn.',
].join(' ');

/** naru-kit §4.4: without Aside, naru's browser is the browser for web work. */
export const BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE = [
  'naru browser: the mcp__naru__browser_* tools drive naru\'s own browser on this computer (Chrome or Edge on a profile of naru\'s own, which keeps logins between sessions).',
  'Aside is not installed here, so this is your browser for web work: use it for sites that need a login, pages a plain web fetch cannot read, clicking or filling in forms, and screenshots. An official API or CLI, or a plain web fetch of a public page, still comes first when it does the job.',
  SESSION_USE,
  SIDE_VIEW_TABS,
  'If a page needs a login you are not in, a two-factor code or a CAPTCHA: call request_browser_login with browser "chrome", tab = the session\'s tabId, why "not_logged_in" (or two_factor / captcha), then end your turn. Never ask for a password in the chat.',
].join(' ');

/** The browser tools' instructions for this computer: with or without Aside. */
export function browserToolInstructions(options: { aside: boolean }): string {
  return options.aside ? BROWSER_TOOL_INSTRUCTIONS : BROWSER_TOOL_INSTRUCTIONS_NO_ASIDE;
}

/** naru (M17 §15.6): added when the user's desktop app lends this conversation its side-view browser. */
export const PANE_TOOL_INSTRUCTIONS = [
  'Side view browser: the user has this conversation open in the naru desktop app, whose side view is a real browser they use themselves.',
  'Right now the mcp__naru__browser_* tools work in that browser, not in naru Chrome: browser_create_session or browser_list_sessions gives you its session, and the page is exactly what the user sees beside the chat.',
  'localhost there is this computer\'s localhost (it is tunnelled), so open test servers by their usual http://localhost:<port> address.',
  'The tabs are the user\'s: do not close tabs you did not open. When the user clicks or types in it, your next action waits until they stop.',
  'A message may carry side-view memos ("[옆 화면 메모 N] …" with a page, a target and a picture): the user pointed at that spot in this browser. Find it with browser_inspect (the target\'s selector) in the side view session, then change the code; check the result in the same tab.',
].join(' ');

type ToolContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
type ToolResult = { content: ToolContent[]; isError?: boolean };

const omitScreenshot = (key: string, value: unknown) => (key === 'screenshotDataUrl' ? undefined : value);
const json = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, omitScreenshot, 2) }] });
const DATA_URL = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=]+)$/i;

/** The JSON without the data URL, then the screenshot as an image block (#1618's pageViewResponse). */
export function pageView(value: unknown): ToolResult {
  const result = json(value);
  const dataUrl = (value as { session?: { screenshotDataUrl?: unknown } } | null)?.session?.screenshotDataUrl;
  const match = typeof dataUrl === 'string' ? DATA_URL.exec(dataUrl) : null;
  if (match) result.content.push({ type: 'image', data: match[2], mimeType: match[1] });
  return result;
}

export type BrowserToolContext = {
  /** The naru conversation id, read at call time (a new conversation gets it mid-turn). */
  ownerId: () => string | null;
};

type Service = typeof browserUseService;

/**
 * Builds the tool list for one turn. `service` is replaceable for tests.
 * Every call on an existing session first checks that it belongs to this conversation.
 */
export function createBrowserTools(context: BrowserToolContext, service: Service = browserUseService) {
  const guard = async (run: () => Promise<ToolResult>): Promise<ToolResult> => {
    try {
      return await run();
    } catch (error) {
      return { content: [{ type: 'text', text: (error as Error)?.message || String(error) }], isError: true };
    }
  };
  const owned = (sessionId: string) => service.assertOwner(sessionId, context.ownerId());
  const sessionId = z.string().min(1).max(64).describe('Browser session id from browser_create_session');

  return [
    tool('browser_create_session',
      'Open a new naru Chrome tab session that you control. Logins made in naru Chrome stay in its profile. Optionally name a separate background profileName.',
      { profileName: z.string().max(80).optional().describe('Optional separate profile name (default: the naru Chrome profile)') },
      async (args) => guard(async () => json(await service.createAgentSession({ profileName: args.profileName ?? null, ownerId: context.ownerId() })))),
    tool('browser_list_sessions', 'List this conversation\'s naru Chrome sessions.', {},
      async () => guard(async () => json(await service.listAgentSessions(context.ownerId())))),
    tool('browser_snapshot', 'Capture current page metadata, visible body text, and a screenshot image for a Browser session.',
      { sessionId },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return pageView(await service.agentSnapshot(args.sessionId));
      })),
    tool('browser_take_screenshot', 'Capture a screenshot image of the current page for a Browser session, with the same page metadata and visible body text as browser_snapshot.',
      { sessionId },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return pageView(await service.agentSnapshot(args.sessionId));
      })),
    tool('browser_navigate', 'Navigate a Browser session to an HTTP or HTTPS URL.',
      { sessionId, url: z.string().min(1).max(4000) },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentNavigate(args.sessionId, args.url));
      })),
    tool('browser_history', 'Go back, go forward, or reload the page (like the browser\'s own buttons).',
      { sessionId, action: z.enum(['back', 'forward', 'reload']) },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentHistory(args.sessionId, args.action));
      })),
    tool('browser_inspect', 'Read one element in detail by CSS selector (or visible text): its attributes (href, src, class…), size and position, computed styles (font, color, spacing) and HTML. Use it for a side-view memo\'s selector before changing the code.',
      { sessionId, selector: z.string().max(1000).optional(), text: z.string().max(300).optional() },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentInspect(args.sessionId, { selector: args.selector, text: args.text }));
      })),
    tool('browser_click', 'Click an element by CSS selector, visible text, or x/y coordinates.',
      { sessionId, selector: z.string().optional(), text: z.string().optional(), x: z.number().optional(), y: z.number().optional() },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentClick(args.sessionId, { selector: args.selector, text: args.text, x: args.x, y: args.y }));
      })),
    tool('browser_type', 'Type text into the focused page or fill a CSS selector. Set submit to press Enter after typing.',
      { sessionId, selector: z.string().optional(), text: z.string(), submit: z.boolean().optional() },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentType(args.sessionId, { selector: args.selector, text: args.text, submit: args.submit === true }));
      })),
    tool('browser_fill_form', 'Fill multiple form fields using CSS selectors.',
      { sessionId, fields: z.array(z.object({ selector: z.string().min(1), value: z.string() })).min(1).max(50) },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentFillForm(args.sessionId, args.fields));
      })),
    tool('browser_press_key', 'Press a keyboard key, for example Enter, Escape, Tab, or Control+A.',
      { sessionId, key: z.string().min(1).max(64) },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentPressKey(args.sessionId, args.key));
      })),
    tool('browser_select_option', 'Select option values in a select element found by CSS selector.',
      { sessionId, selector: z.string().min(1), values: z.array(z.string()) },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentSelectOption(args.sessionId, args.selector, args.values));
      })),
    tool('browser_upload_file', 'Attach local files to a file input (defaults to the first input[type=file]). Paths must be absolute files on this computer, up to 10 files of 25 MB each.',
      { sessionId, selector: z.string().optional().describe('CSS selector of the file input. Defaults to input[type="file"].'), paths: z.array(z.string()).min(1).max(10).describe('Absolute paths of the files to upload.') },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentUploadFiles(args.sessionId, { selector: args.selector, paths: args.paths }));
      })),
    tool('browser_wait_for', 'Wait for visible text, a URL pattern, or a short timeout.',
      { sessionId, text: z.string().optional(), url: z.string().optional(), timeoutMs: z.number().optional() },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentWaitFor(args.sessionId, { text: args.text, url: args.url, timeoutMs: args.timeoutMs }));
      })),
    tool('browser_tabs', 'List, open, select, or close this session\'s tabs.',
      { sessionId, action: z.enum(['list', 'new', 'select', 'close']).optional(), index: z.number().int().min(0).optional(), url: z.string().optional() },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentTabs(args.sessionId, { action: args.action, index: args.index, url: args.url }));
      })),
    tool('browser_close_session', 'Close a Browser session and its tabs.',
      { sessionId },
      async (args) => guard(async () => {
        owned(args.sessionId);
        return json(await service.agentStopSession(args.sessionId));
      })),
  ];
}
