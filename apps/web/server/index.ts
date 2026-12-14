#!/usr/bin/env node
// Load environment variables before other imports execute.
import './load-env.js';
import fs, { promises as fsPromises } from 'fs';
import path from 'path';
import os from 'os';
import http from 'http';

import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';

import type { LLMProvider, ProviderAuthStatus } from '@/shared/types.js';
import { AppError, findApplicationRoot, getModuleDirectory, IS_PLATFORM, terminalTextStyles } from '@/shared/utils.js';
import {
    closeSessionsWatcher,
    initializeSessionsWatcher,
    providerRuntimeService,
    resolveNewChatProvider,
    sessionsService,
} from '@/modules/providers/index.js';
import { chatRunRegistry, createWebSocketServer, handleChatConnection, onRunSettled, runDetachedChatTurn } from '@/modules/websocket/index.js';
import { initializeCrossSubagents } from '@/modules/cross-subagent/index.js';
import { createAccessGuardMiddleware, createAccessPolicy } from '@/modules/access-guard/index.js';
import { codexPlanUsage, createPlanUsageRouter, geminiPlanUsage, planUsage } from '@/modules/plan-usage/index.js';
import { setPlanUsageRecordedListener } from '@/modules/plan-usage/plan-usage.instance.js';
import { createProviderAccountsRouter, providerAccountsService } from '@/modules/provider-accounts/index.js';
import { removeNaruAgyMcpEntries } from '@/modules/providers/list/gemini/gemini-send-file-mcp.js';
import { collectInterruptedWork, createLimitResumeRouter, freezeOutstandingWork, recoverInterruptedTurns } from '@/modules/rate-limit-resume/index.js';
import { createTailscaleAuthRouter, parseOwnerLogins } from '@/modules/tailscale-auth/index.js';
import { createDevicePairRouter, createDevicesRouter, devices, setDeviceTokenIssuer } from '@/modules/devices/index.js';
import { createTestDeviceGuard } from '@/modules/devices/test-device.guard.js';
import { createComputerRouter, readComputerInfo, readComputerStatus, type ComputerStatusDependencies } from '@/modules/computer/index.js';
import { createNaruUpdate, createNaruUpdateRouter, createUpdateFollower } from '@/modules/naru-update/index.js';
import { closeIdleSessionArchiver, createIdleArchiveRouter, initializeIdleSessionArchiver } from '@/modules/naru-idle-archive/index.js';
import { createDriveLogRouter, createTripStore } from '@/modules/drive-log/index.js';
import { createMemoryService, createMemoryTidier, memoryStore, projectCommitTitles, projectUserLines, readMemoryUsage, registeredProjects, runTidyWithCodex, trackMemoryUsage, createMemoryRouter, readMemorySettings, setMemoryEnabled, setMemoryProjectOff, sessionMemoryProject, emitMemoryEvent } from '@/modules/memory/index.js';
import { generateToken, LOCK_POLICY_CONFIG_KEY, readLockPolicy } from '@/modules/auth/index.js';
import { board, boardChangeListeners, createBoardRouter, isRegisteredProjectPath, turnSettledListeners } from '@/modules/board/index.js';
import { closeDay, createBriefingRouter, createDayDigests, createFlowRouter, createMorningBriefing, createSummarizer, createSummaryModel, dayRange, readSessionFlows, readSummarizerSettings, setSessionFlowBoard, setTurnStopListener, setWorkLogListener, startWorkLog } from '@/modules/flow/index.js';
import { claudeWarmHold } from '@/shared/claude-warm-hold.js';
import { buildKiroClaudeEnv, readKiroClaudeGatewayConfig } from '@/modules/providers/list/claude/kiro-claude-gateway.js';
import { connectedClients, WS_OPEN_STATE } from '@/modules/websocket/services/websocket-state.service.js';
import { broadcastSessionUpsertedBatch } from '@/modules/websocket/index.js';
import { setVoiceDefaults } from '@/modules/voice/index.js';
import { createVoiceReplyRouter, setVoiceReportLength, setVoiceTtsPreference, speechBackendConfigured, speechStartListeners, synthesizeWithBackend, voiceReply } from '@/modules/voice-reply/index.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { matchModel } from '@/modules/providers/services/model-names.js';
import { closeSecretaryAuxBrains, createLoopbackPort, createSecretaryRouter, effectiveAuxProvider, ensureReadyProviders, listSecretaryDispatches, listSecretaryItems, listSecretaryTurns, noteFlowSummarized, noteVoiceReplySpoken, runFlowSummaryWithGemini, secretaryReportLength, secretaryAuxMode, secretaryTtsPreference, secretaryVoiceSample, setSecretaryVoiceReply, secretary, secretaryBriefer, secretaryRelays, secretarySendOptions, secretaryClips, secretaryDispatcher, secretaryHistory, secretaryOnCardChanged, secretaryOnTurnSettled, secretaryPhone, setSecretaryDispatchPort, setSecretaryRuntime, setSecretaryStatus, secretaryHome, secretaryLearner, secretaryDue, offerSecretaryDue, secretaryItemFor, setSecretaryItemDue, parseSecretaryWhen, secretaryProjects, setSecretaryLearnClock, secretaryRepos, setSecretaryRepoRemotes, secretaryApps, secretaryHandsHub, secretaryHands, secretaryLanes, secretaryLaneFor, secretaryDeviceOf, secretaryIsTestRequest, secretaryLaneOf } from '@/modules/secretary/index.js';
import { getGlobalImageAssetsDir } from '@/shared/image-attachments.js';
import { assetsPublicRoutes, startAssetsRetention } from '@/modules/assets/index.js';
import { createDeckRouter, setDeckAppRoot, startDeckPluginSync } from './modules/deck/index.js';
import { addComputerToHub, AGGREGATE_DEADLINE_MS, answering, createHubAdminRouter, createHubAssetsFallback, createHubAggregateMiddleware, createHubRelayRouter, createHubSearchMiddleware, mergeComputerStatus, createHubRoutingMiddleware, dispatchRemoteQueuedMessages, findRemoteComputer, indexFromPayload, listRemoteComputers, remoteProjectFolder, listUpdateComputers, ownerOfPath, refreshRemoteNames, remoteJson, remoteRequest, setRemoteComputersListener, startHubNotifications, warmHubIndex } from '@/modules/hub/index.js';
import { claimDueSnoozes, createNotificationSnoozeRouter } from '@/modules/notification-snooze/index.js';
import { closeBrowserLive, createBrowserLoginRouter, setHandoffQueueKick, startHandoffExpiry, stopHandoffExpiry } from '@/modules/browser-live/index.js';
import { createSideViewRouter, setSideViewSender, stopSideView } from '@/modules/side-view/index.js';
import { createNotificationEvent, notifyUserIfEnabled, resendNotificationPayload } from '@/modules/notifications/index.js';
import { listSessionsAwaitingApproval } from '@/modules/providers/list/claude/claude-runtime.provider.js';

import { getConnectableHost } from '../shared/networkHosts.js';

import { createGitModule } from './modules/git/index.js';
import { githubRoutes } from './modules/github/index.js';
import {
    authenticateToken,
    authenticateWebSocket,
    authRoutes,
    validateApiKey,
} from './modules/auth/index.js';
import { taskmasterRoutes } from './modules/taskmaster/index.js';
import { commandsRoutes } from './modules/commands/index.js';
import { settingsRoutes } from './modules/settings/index.js';
import { createSystemModule } from './modules/system/index.js';
import { createAgentModule } from './modules/agent/index.js';
import projectModuleRoutes from './modules/projects/projects.routes.js';
import notificationRoutes from './modules/notifications/notifications.routes.js';
import { userRoutes } from './modules/user/index.js';
import { hubOrigin, learnHubOrigin } from './modules/user/preferences.sync.js';
import { createSharedSettingsRouter, createSharedSettingsSync } from './modules/shared-settings/index.js';
import {
    getPluginPort,
    pluginsRoutes,
    startEnabledPluginServers,
    stopAllPlugins,
} from './modules/plugins/index.js';
import providerRoutes from './modules/providers/provider.routes.js';
import { voiceRoutes } from './modules/voice/index.js';
import {
    closeScheduledMessageDispatcher,
    dispatchQueuedMessages,
    initializeScheduledMessageDispatcher,
    scheduledMessagesRoutes,
    setScheduledMessagesListener,
} from './modules/scheduled-messages/index.js';
import browserUseRoutes from './modules/browser-use/browser-use.routes.js';
import { assetsRoutes } from './modules/assets/index.js';
import { fileTreeRoutes } from './modules/file-tree/index.js';
import { worktreesRoutes } from './modules/worktrees/index.js';
import browserUseMcpRoutes from './modules/browser-use/browser-use-mcp.routes.js';
import { createNaruKitRouter } from './modules/naru-kit/naru-kit.routes.js';
import { browserUseService } from './modules/browser-use/browser-use.service.js';
import { createDeviceConnectRouter, createTailscaleCli, detectSupervisor, readEnvFile, restartThroughSupervisor, setDeviceToolDependencies, windowsNaruTaskRunning } from '@/modules/device-connect/index.js';
import { appConfigDb, initializeDatabase, sessionDraftsDb, sessionsDb, userDb, workLogDb } from './modules/database/index.js';
import { createMailboxRouter, createMailboxService, setMailboxToolService } from '@/modules/mailbox/index.js';
import { createThemeBoardRouter, createThemeRouter, forwardToHub, themeMirror } from '@/modules/theme/index.js';
import { createPreferenceSync } from '@/modules/user/index.js';
import { notifyMailboxItem } from '@/modules/naru-notify/index.js';
import { configureWebPush } from './modules/notifications/index.js';
import { precompressedStatic } from '@/shared/precompressed-static.js';
import { createJsonCompressionMiddleware } from '@/shared/json-compression.js';

// naru (docs/specs/memory.md 1a): project memory Claude · Gemini · Codex share, in ~/.naru/memory.
// On start it brings in this computer's Claude memories once; after 04:00 each day it tidies the
// projects that changed (§5, a tool-free call to the flow summary's cheap model) and commits a backup.
const projectMemory = createMemoryService({
    store: memoryStore,
    projects: registeredProjects,
    // NARU_MEMORY_TIDY=off: no daily tidy (test servers on a DB copy).
    tidier: process.env.NARU_MEMORY_TIDY === 'off' ? null : createMemoryTidier({
        store: memoryStore,
        // Claude (Haiku) or Gemini as the flow summary picks; Codex when neither can run (§5.2).
        model: async (prompt, job) => {
            try {
                return await flowModel(prompt, readSummarizerSettings().route, job);
            } catch (error) {
                console.warn('[memory] tidy model failed, trying Codex:', error instanceof Error ? error.message : error);
                return runTidyWithCodex(prompt, job);
            }
        },
        projects: registeredProjects,
        userLines: projectUserLines,
        commits: projectCommitTitles,
        usage: readMemoryUsage,
        applyNow: process.env.NARU_MEMORY_TIDY_APPLY === '1',
    }),
});

const __dirname = getModuleDirectory(import.meta.url);
// The server source runs from /server, while the compiled output runs from /dist-server/server.
// Resolving the app root once keeps every repo-level lookup below aligned across both layouts.
const APP_ROOT = findApplicationRoot(__dirname);
const installMode = fs.existsSync(path.join(APP_ROOT, '.git')) ? 'git' : 'npm';
// Version of the code that is actually running, captured once at process
// startup. This intentionally does NOT re-read package.json per request: after
// an update replaces the files on disk, package.json reflects the NEW version
// while this long-lived process still runs the OLD code. The frontend bundle is
// rebuilt on update, so a mismatch between this value and the frontend's
// build-time version means the server was updated but not restarted.
const RUNNING_VERSION = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version || null;
    } catch {
        return null;
    }
})();
const systemRoutes = createSystemModule({
    appRoot: APP_ROOT,
    installMode,
    isPlatform: IS_PLATFORM,
});
console.log('SERVER_PORT from env:', process.env.SERVER_PORT);

const SERVER_PORT = Number.parseInt(process.env.SERVER_PORT || '3001', 10);
// naru: the server only listens on loopback; other devices come in through `tailscale serve`.
const HOST = process.env.HOST || '127.0.0.1';
const DISPLAY_HOST = getConnectableHost(HOST);
const VITE_PORT = process.env.VITE_PORT || 5173;
// naru: every HTTP and WebSocket request must use our Host and, if present, our Origin (PLAN §8).
const accessPolicy = createAccessPolicy({
    serverPort: SERVER_PORT,
    vitePort: VITE_PORT,
    tsHost: process.env.NARU_TS_HOST,
});

const app = express();
const server = http.createServer(app);
// naru: Node cuts any request after 5 minutes by default (requestTimeout), which
// would abort a multi-GB upload (attachments and file-tree uploads go up to 10 GB)
// on a slow link. Header arrival is still bounded by headersTimeout.
server.requestTimeout = 0;
const queryClaude = providerRuntimeService.getRunner('claude');
const queryCursor = providerRuntimeService.getRunner('cursor');
const queryCodex = providerRuntimeService.getRunner('codex');
const queryOpenCode = providerRuntimeService.getRunner('opencode');
const queryGemini = providerRuntimeService.getRunner('gemini');
const gitRoutes = createGitModule({
    queryClaude,
    queryCursor,
});
const agentRoutes = createAgentModule({
    queryClaude,
    queryCursor,
    queryCodex,
    queryOpenCode,
    queryGemini,
});

// Single WebSocket server that handles chat, shell, and plugin proxy paths.
// A completed run stays subscribable while its session's background work
// (agents, workflows, backgrounded commands) is still reporting through it,
// or while an idle Claude process is kept warm for a fast follow-up turn.
chatRunRegistry.setRetentionGuard((sessionId) => providerRuntimeService.hasBackgroundWork(sessionId) || providerRuntimeService.hasWarmHold(sessionId));

createWebSocketServer(server, {
    accessPolicy,
    verifyClient: {
        isPlatform: IS_PLATFORM,
        authenticateWebSocket,
    },
    chat: {
        runtime: providerRuntimeService,
    },
    shell: {
        resolveProviderSessionId: (sessionId, provider) => {
            const dbSession = sessionsDb.getSessionById(sessionId);
            if (dbSession) {
                return dbSession.provider_session_id ?? null;
            }

            return null;
        },
    },
    getPluginPort,
    // naru (M13, browser-login §6.5): people may not drive a tab while its session's Claude turn runs.
    browserLive: {
        isAgentBusy: (sessionId) => chatRunRegistry.isProcessing(sessionId),
    },
});

app.use(createAccessGuardMiddleware(accessPolicy));
app.use(cors({ origin: accessPolicy.allowedOrigins, exposedHeaders: ['X-Refreshed-Token', 'X-Auth-Error'] }));
app.use(express.json({
    limit: '50mb',
    type: (req) => {
        // Skip multipart/form-data requests (for file uploads like images)
        const contentType = req.headers['content-type'] || '';
        if (contentType.includes('multipart/form-data')) {
            return false;
        }
        return contentType.includes('json');
    }
}));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Public health check endpoint (no authentication required)
app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        installMode,
        version: RUNNING_VERSION
    });
});

// Optional API key validation (if configured)
app.use('/api', validateApiKey);

// naru (M7, multi-machine §8): this Mac is the hub — other computers' sessions
// are served from here. Lists are merged with theirs; a request about a remote
// session/project is relayed to that computer as the hub (its JWT, not the
// browser's); /c/:id/... relays any path explicitly. All of it needs a hub login.
let hubDeviceId: string | null = null;
const getHubDeviceId = () => {
    if (!hubDeviceId) {
        hubDeviceId = appConfigDb.get('naru_hub_device_id');
        if (!hubDeviceId) {
            hubDeviceId = `naru-hub-${crypto.randomUUID()}`;
            appConfigDb.set('naru_hub_device_id', hubDeviceId);
        }
    }
    return hubDeviceId;
};
app.use('/api/hub', authenticateToken, createHubAdminRouter(getHubDeviceId));
// naru (2026-12-01): a computer added or removed (Settings, devices_add, the hub script) reaches
// every open screen at once — the sidebar refetches, the desktop app's computer button adds it.
setRemoteComputersListener(({ added }) => {
    const payload = JSON.stringify({
        kind: 'hub_computers_changed',
        added: added.map(({ id, name, origin }) => ({ id, name, origin })),
        timestamp: new Date().toISOString(),
    });
    connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(payload);
    });
});
// naru (naru-kit §6.5 ⑧): "다른 기기 연결" — Tailscale state here, find naru on the tailnet,
// and the one button that shares this server with `tailscale serve` (never funnel).
const deviceConnectEnvFile = path.join(APP_ROOT, '.env');
const deviceConnectDependencies = {
    tailscale: createTailscaleCli(),
    port: SERVER_PORT,
    envFilePath: deviceConnectEnvFile,
    env: process.env,
    hasAccount: () => userDb.hasUsers(),
    isPlatform: IS_PLATFORM,
    supervisor: () => detectSupervisor({
        port: SERVER_PORT,
        configuredPort: Number.parseInt(readEnvFile(deviceConnectEnvFile).SERVER_PORT || '3001', 10),
        windowsTaskRunning: () => windowsNaruTaskRunning(),
    }),
    added: () => listUpdateComputers(),
    restart: restartThroughSupervisor,
};
app.use('/api/device-connect', authenticateToken, createDeviceConnectRouter(deviceConnectDependencies));
// The same steps by talking ("집 컴퓨터랑 연결해 줘"): the devices_* tools in naru's MCP server.
setDeviceToolDependencies({ ...deviceConnectDependencies, add: (address) => addComputerToHub(address, { getDeviceId: getHubDeviceId }) });
app.use('/api/assets', createHubAssetsFallback(authenticateToken));
// phone-isolation: the test phone changes only test sessions — checked before a request is relayed to another computer,
// both the explicit `/c/<computer>/api/...` relay and the automatic routing below (same rule table)
app.use('/c/:computerId', createTestDeviceGuard({ authenticate: authenticateToken, stripApi: true, projectFolder: remoteProjectFolder }));
app.use('/c/:computerId', authenticateToken, createHubRelayRouter());
app.use('/api', createTestDeviceGuard({ authenticate: authenticateToken, speechSession: (id) => voiceReply?.sessionOf(id) ?? null, projectFolder: remoteProjectFolder }));
app.use('/api', createJsonCompressionMiddleware());
app.use('/api', createHubAggregateMiddleware({ authenticate: authenticateToken }));
app.use('/api', createHubSearchMiddleware(authenticateToken));
app.use('/api', createHubRoutingMiddleware(authenticateToken));

// naru (M3): JWT for an owner's Tailscale identity (multi-machine §5). Mounted
// before the password routes; refuses localhost and anything not via serve.
app.use('/api/auth/tailscale', createTailscaleAuthRouter({
    policy: () => ({ tsHost: process.env.NARU_TS_HOST, owners: parseOwnerLogins(process.env.NARU_OWNER_LOGINS) }),
    getUser: () => userDb.getFirstUser() as { id: number; username: string } | undefined,
    generateToken,
    touchLastLogin: (userId) => userDb.updateLastLogin(userId),
    devices,
    learnHub: (origin) => learnHubOrigin(origin),
    shouldRequirePassword: () => {
        const policy = readLockPolicy(
            appConfigDb.get(LOCK_POLICY_CONFIG_KEY),
            userDb.getFirstUserWithPassword()?.password_hash,
        );
        return policy.hasPassword && !policy.allowTailscaleBypass;
    },
}));
// naru sec-devices(secretary.md §기기): 허브의 기기 목록 · 폐기 · 새 기기 코드. 코드 넣기 · 승인 기다리기만 토큰 없이(접근 지킴이는 그대로)
setDeviceTokenIssuer((deviceId) => {
    const user = userDb.getFirstUser() as { id: number; username: string } | undefined;
    if (!user) throw new Error('로그인 계정이 없다');
    return generateToken(user, { deviceId });
});
app.use('/api/devices/pair', createDevicePairRouter(devices));
app.use('/api/devices', authenticateToken, createDevicesRouter(devices));
// naru (M4): work cards and the kanban board.
app.use('/api/board', authenticateToken, createBoardRouter({
    board,
    isRegisteredProjectPath,
    sendReply: ({ sessionId, userId, content, options }) =>
        runDetachedChatTurn({ sessionId, userId, content, options }, { runtime: providerRuntimeService } as never),
    pendingApprovals: (sessionId) => providerRuntimeService.getPendingApprovalsForSession(sessionId),
    resolveApproval: (requestId, decision) => providerRuntimeService.resolveToolApproval(requestId, decision),
    createSession: (provider, projectPath, firstMessage) => sessionsService.createAppSession(provider as LLMProvider, projectPath, firstMessage).sessionId,
}));
// naru (M10, specs/flow.md): the work log behind the flow view, and its summarizer (§6).
const flowModel = createSummaryModel({
    kiroEnv: () => {
        const gateway = readKiroClaudeGatewayConfig();
        return gateway ? buildKiroClaudeEnv(process.env, gateway) : null;
    },
    provider: effectiveAuxProvider,
    auxMode: secretaryAuxMode,
    geminiRun: runFlowSummaryWithGemini,
});
const broadcastFlowUpdated = (detail: Record<string, unknown>) => {
    const payload = JSON.stringify({ kind: 'flow_updated', ...detail, timestamp: new Date().toISOString() });
    connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(payload);
    });
};
// M11 (everyday-flow §5.2): a session's list line changed without its transcript changing (a summary,
// a question or approval wait, a schedule). `session_flow` carries the new field; unlike
// `session_upserted` it never marks the row as needing attention.
const broadcastSessionFlow = (sessionId: string) => {
    const flow = readSessionFlows([sessionId]).get(sessionId);
    if (!flow) return;
    const payload = JSON.stringify({ kind: 'session_flow', sessionId, flow, timestamp: new Date().toISOString() });
    connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(payload);
    });
};
setScheduledMessagesListener(broadcastSessionFlow);
const flowSummarizer = createSummarizer({
    model: flowModel,
    onSummarized: (sessionId) => {
        broadcastFlowUpdated({ sessionId });
        broadcastSessionFlow(sessionId);
        // voice-reply-short: 원고 없이 끝난 비서 보낸 일의 보고가 이 head · body를 기다린다
        noteFlowSummarized(sessionId);
    },
    onTitleChanged: (sessionId) => {
        void broadcastSessionUpsertedBatch(new Set([sessionId])).catch(() => {});
    },
});
setWorkLogListener((sessionId) => flowSummarizer.noteActivity(sessionId));
// M11 (everyday-flow §5.7): a stop changes the turn's outcome without the transcript changing.
setTurnStopListener((sessionId) => {
    broadcastFlowUpdated({ sessionId });
    broadcastSessionFlow(sessionId);
});
// A question or approval wait is summarized at once (§6.1), not after the quiet period.
boardChangeListeners.add((card, change) => {
    if (card.state === 'approval_wait' && change?.from !== 'approval_wait') flowSummarizer.waitingNow(card.sessionId);
    if (change && change.from !== card.state) broadcastSessionFlow(card.sessionId);
});
const flowDigests = createDayDigests({
    model: flowModel,
    settings: readSummarizerSettings,
    today: () => dayRange(undefined)!,
    onDigest: (scope, date) => broadcastFlowUpdated({ digest: scope, date }),
    // §9: on the hub, the other computers' days come from their own servers.
    remoteDays: async (date) => {
        const computers = listRemoteComputers();
        if (computers.length === 0) return [];
        const days = await Promise.all(computers.map(async (computer) => {
            try {
                const view = await remoteJson(computer, `/api/flow/digest?scope=computer&date=${encodeURIComponent(date)}`) as { digest?: unknown; madeAt?: string | null };
                return { computerId: computer.id, name: computer.name, digest: (view?.digest ?? null) as never, madeAt: view?.madeAt ?? null };
            } catch {
                return null;
            }
        }));
        return days.filter((day): day is NonNullable<typeof day> => day !== null);
    },
    localName: () => readComputerInfo(computerConfigStore, RUNNING_VERSION ?? '0.0.0').name,
    // The hub's "주제별" groups every computer's sessions; others come from their day lists.
    remoteTopicRows: async (date) => {
        const computers = listRemoteComputers();
        const lists = await Promise.all(computers.map(async (computer) => {
            try {
                const day = await remoteJson(computer, `/api/flow/day?date=${encodeURIComponent(date)}`) as { sessions?: Array<Record<string, any>> };
                return (day?.sessions ?? []).filter((row) => !row.done).map((row) => ({
                    sessionId: String(row.sessionId),
                    title: String(row.title ?? ''),
                    projectName: String(row.projectName ?? ''),
                    computerName: computer.name,
                    line: String(row.latest?.head ?? row.latest?.preview ?? ''),
                }));
            } catch {
                return [];
            }
        }));
        return lists.flat();
    },
});
// §7 하루 마감: after 04:00, the day before is fixed once.
setInterval(() => {
    const today = dayRange(undefined)!;
    const yesterday = dayRange(undefined, Date.parse(today.from) - 60 * 60 * 1000)!;
    if (!readSummarizerSettings().enabled) return;
    void closeDay({ range: yesterday, digests: flowDigests, summarize: (sessionId) => flowSummarizer.summarizeNow(sessionId, false) })
        .then((result) => { if (result.projects) console.log('[flow] day closed', { date: yesterday.date, ...result }); })
        .catch((error) => console.warn('[flow] day close failed', error instanceof Error ? error.message : error));
}, 15 * 60 * 1000).unref();
const flowBoardSnapshot = (sessionId: string) => {
    const card = board.getCard(sessionId);
    return card ? { state: card.state, waitingKind: card.waitingFor?.kind ?? null, waitingDetail: card.waitingFor?.detail ?? null, lastActivityAt: card.lastActivityAt, readAt: card.readAt ?? null } : null;
};
setSessionFlowBoard(flowBoardSnapshot);
// M11 (specs/everyday-flow.md §5.9): the morning briefing — the hub makes it at the set time
// (Settings > Work), speaks it with the voice replies' voice and tells connected clients.
const morningBriefing = createMorningBriefing({
    isHub: () => listRemoteComputers().length > 0,
    remoteComputers: () => listRemoteComputers().map((computer) => ({ id: computer.id, name: computer.name })),
    localName: () => readComputerInfo(computerConfigStore, RUNNING_VERSION ?? '0.0.0').name,
    remoteJson: (computer, remotePath) => {
        const target = findRemoteComputer(computer.id);
        return target ? remoteJson(target, remotePath) : Promise.reject(new Error('unknown computer'));
    },
    boardSnapshot: flowBoardSnapshot,
    awaitingIds: () => listSessionsAwaitingApproval(),
    synthesize: speechBackendConfigured ? synthesizeWithBackend : null,
    assetsDir: getGlobalImageAssetsDir(),
    // `briefing_ready` to every connected client (the phone has no FCM; a closed app hears nothing).
    broadcast: (event) => {
        const payload = JSON.stringify({ ...event, timestamp: new Date().toISOString() });
        connectedClients.forEach((client) => {
            if (client.readyState === WS_OPEN_STATE) client.send(payload);
        });
    },
});
morningBriefing.start();
app.use('/api/flow/briefing', authenticateToken, createBriefingRouter(morningBriefing));
app.use('/api/flow', authenticateToken, createFlowRouter({
    boardSnapshot: flowBoardSnapshot,
    summarizer: flowSummarizer,
    digests: flowDigests,
    // 흐름에서 바로 답하기 (2026-11-29): the same runtime calls the old board used, and a reply
    // runs with the options of the session's last turn (its card keeps them).
    pendingApprovals: (sessionId) => providerRuntimeService.getPendingApprovalsForSession(sessionId) as unknown[],
    resolveApproval: (requestId, decision) => providerRuntimeService.resolveToolApproval(requestId, decision),
    sendReply: ({ sessionId, userId, content }) =>
        runDetachedChatTurn({ sessionId, userId, content, options: board.getCard(sessionId)?.lastRunOptions ?? {} }, { runtime: providerRuntimeService } as never),
}));
// naru (M15, docs/specs/deck.md): the Mirabox deck's rows and settings; the hub merges every computer's rows.
app.use('/api/deck', authenticateToken, createDeckRouter({
    boardSnapshot: flowBoardSnapshot,
    busySessions: async () => (await sessionsService.listRunningSessions()).map((entry) => entry.sessionId),
    // §21: the deck wears the user's theme; the theme board's deck preview draws with the plugin beside this app.
    currentLook: (request) => currentLookOf(request),
}));
setDeckAppRoot(APP_ROOT);
// naru: how long a session may sit idle before it leaves the active lists.
app.use('/api/naru/idle-archive', authenticateToken, createIdleArchiveRouter());
// naru (2026-11-29): Settings > About — resume after the weekly plan limit too (off by default).
app.use('/api/naru/limit-resume', authenticateToken, createLimitResumeRouter());
// 폰 운행 기록(naru-android drive-remote) — `~/.naru/trips/<기기>/<날짜>.log`
app.use('/api/diag', authenticateToken, createDriveLogRouter(createTripStore()));
// naru (docs/specs/memory.md §4.6): the project memory screen — list, fix a line, forget, bring back, switches.
app.use('/api/memory', authenticateToken, createMemoryRouter({
    store: memoryStore,
    settings: readMemorySettings,
    setEnabled: setMemoryEnabled,
    setProjectOff: setMemoryProjectOff,
    sessionProject: sessionMemoryProject,
    lastTidy: () => (memoryStore.readState<{ lastRun?: unknown }>('tidy') as { lastRun?: unknown }).lastRun ?? null,
    emitChange: (change) => {
      claudeWarmHold.invalidateAll('memory_changed');
      emitMemoryEvent({ appSessionId: '', projectId: change.projectId, kind: change.kind === 'forgotten' ? 'forgotten' : 'saved', scope: change.projectId ? 'project' : 'global', name: change.name });
    },
}));
// naru (M6): snooze from a push notification (service worker; the signed token is the check).
app.use('/api/notification-snooze', createNotificationSnoozeRouter());
setInterval(() => {
    try {
        for (const { userId, payload } of claimDueSnoozes()) resendNotificationPayload(userId, payload);
    } catch (error) {
        console.error('[naru] snoozed notifications failed:', error);
    }
}, 30_000).unref();
// naru (M5): a tab played a voice reply (suppresses the "voice reply ready" push).
app.use('/api/voice-reply', authenticateToken, createVoiceReplyRouter(voiceReply));
// 음성 비서(docs/specs/secretary.md): 글을 넣으면 문장과 행동이 흘러나온다. 지금은 연습 모드뿐(보내지 않고 기록만).
app.use('/api/secretary', authenticateToken, createSecretaryRouter(secretary, { list: listSecretaryTurns, clips: secretaryClips, dispatcher: secretaryDispatcher, listDispatches: listSecretaryDispatches, items: listSecretaryItems, due: { offer: (m, o) => offerSecretaryDue(m, o), setDue: setSecretaryItemDue, parseWhen: parseSecretaryWhen, item: secretaryItemFor }, briefer: secretaryBriefer, history: secretaryHistory, phone: secretaryPhone, home: secretaryHome, learner: secretaryLearner, projects: secretaryProjects, relays: secretaryRelays, repos: secretaryRepos, apps: secretaryApps, hands: { hub: secretaryHandsHub, controller: secretaryHands }, laneFor: secretaryLaneFor, deviceOf: secretaryDeviceOf, isTestRequest: secretaryIsTestRequest, laneOf: secretaryLaneOf, ensureReady: ensureReadyProviders, voiceSample: secretaryVoiceSample }));
// 음성 비서 행동 넓히기 · 끝나면 보고(sec-actions, secretary.md §그냥 말하면 알맞은 행동으로): 상황판이 런타임의 질문 · 승인을
// 읽고(답하지 않는다), 비서가 보낸 · 지켜보는 작업의 턴 끝 · 기다림을 폰에 알린다. 음성 답으로 이미 읽힌 턴은 건너뛴다.
// sec-state: 상황판의 기다림 = 폰의 “내 차례”와 같은 목록, 도는 중 = 실제로 도는 것(이 서버의 턴 · 백그라운드 작업은 바로,
// 터미널 CLI 턴은 5초마다 새로 읽은 것) — 카드 상태만 남은 유령은 세지 않는다.
let secretaryCliBusy: { at: number; ids: string[] } = { at: 0, ids: [] };
setSecretaryRuntime({
    pendingApprovals: (sessionId) => providerRuntimeService.getPendingApprovalsForSession(sessionId) as unknown[],
    awaitingIds: () => listSessionsAwaitingApproval(),
    runningIds: () => {
        if (Date.now() - secretaryCliBusy.at > 5_000) {
            secretaryCliBusy = { ...secretaryCliBusy, at: Date.now() };
            void sessionsService.listRunningSessions().then((entries) => { secretaryCliBusy = { at: Date.now(), ids: entries.map((entry) => entry.sessionId) }; }, () => {});
        }
        // naru (cross-model-subagents): a run_agent child is its parent's work, not one the secretary reports.
        return [...chatRunRegistry.listRunningRuns().map((entry) => entry.sessionId), ...providerRuntimeService.listSessionsWithBackgroundWork(), ...secretaryCliBusy.ids]
            .filter((sessionId) => !sessionsDb.isSubagentChild(sessionId));
    },
});
boardChangeListeners.add((card, change) => secretaryOnCardChanged(card, change));
turnSettledListeners.add((turn) => secretaryOnTurnSettled(turn));
speechStartListeners.add((sessionId, speech) => noteVoiceReplySpoken(sessionId, speech));
// voice-reply-short: 비서가 보낸 일의 보고 = 세션이 쓴 원고(같은 소리를 두 번 읽지 않게 번호로 맞춘다) · 원고 분량 = 비서 설정의 보고 층
setSecretaryVoiceReply(voiceReply ? { wasPlayed: (id) => voiceReply!.wasPlayed(id), markReported: (id) => voiceReply!.markReported(id), whenDone: (id) => voiceReply!.whenDone(id) } : null);
setVoiceReportLength(() => secretaryReportLength());
setVoiceTtsPreference(() => secretaryTtsPreference());
setVoiceDefaults(() => {
    const pref = secretaryTtsPreference();
    return { ttsVoice: pref.voice, ttsTone: pref.tone };
});
// 음성 비서 실제 보내기(sec-dispatch, secretary.md §실제로 보내는 길): 서버 안 채팅 손님이 폰과 같은 chat.send · chat.steer ·
// chat.abort를 채팅 처리기에 넣는다 — 다른 컴퓨터 세션은 허브 중계가, 도는 세션 규칙은 기존 처리기가 맡는다.
// 설정 practice가 켜져 있으면(코드 기본) 이 길은 안 쓰인다.
setSecretaryDispatchPort(createLoopbackPort({
    connect: (socket, request) => handleChatConnection(socket as never, request as never, { runtime: providerRuntimeService } as never),
    userId: () => Number(userDb.getFirstUser()?.id) || null,
    isLocalSession: (sessionId) => Boolean(sessionsDb.getSessionById(sessionId)),
    queue: ({ userId, sessionId, content, options }) => Boolean(sessionDraftsDb.appendQueuedMessage(userId, sessionId, { content, options, attachments: [] })),
    // 새 대화 기본 AI(설정 › 새 대화 기본 AI)로 연다 — 연 AI를 함께 돌려줘 그 AI의 기본 모델을 싣는다(sec-multi-ai 0단계).
    // 말로 고른 AI(sec-spoken-model, “안티그레이비티 네온으로 …”)가 있으면 그것 — 준비 안 됐으면 Claude로 몰래 열지 않고 못 연다고 알린다.
    createLocal: async ({ projectPath, title, provider: asked }) => {
        const owner = Number(userDb.getFirstUser()?.id) || null;
        const provider = asked
            ? await resolveNewChatProvider(owner, { readChoice: () => asked })
            : await resolveNewChatProvider(owner);
        if (asked && provider !== asked) throw Object.assign(new Error(`${asked} is not ready on this computer.`), { code: 'provider-not-ready' });
        return { sessionId: sessionsService.createAppSession(provider, projectPath, title).sessionId, provider };
    },
    remoteForPath: (projectPath) => {
        const owner = ownerOfPath(projectPath);
        if (!owner) return null;
        return findRemoteComputer(owner) ?? { id: owner, name: owner };
    },
    createRemote: async (ref, { projectPath, title, provider: asked }) => {
        const computer = findRemoteComputer(ref.id);
        if (!computer) throw new Error(`The computer for ${projectPath} is not connected to this hub.`);
        // 허브의 “새 대화 기본 AI”(말로 고른 AI가 있으면 그것)를 따르되, 준비됐는지는 그 컴퓨터에 묻는다(안 깔렸거나 로그인 안 됐으면 Claude).
        const provider = await resolveNewChatProvider(Number(userDb.getFirstUser()?.id) || null, {
            authStatus: async (candidate) => (await remoteJson<{ data?: ProviderAuthStatus }>(computer, `/api/providers/${candidate}/auth/status`, fetch, 4_000)).data as ProviderAuthStatus,
            ...(asked ? { readChoice: () => asked } : {}),
        });
        if (asked && provider !== asked) throw Object.assign(new Error(`${asked} is not ready on ${computer.name}.`), { code: 'provider-not-ready' });
        // The same endpoint the phone reaches through the hub (POST /api/providers/sessions).
        const response = await remoteRequest(computer, '/api/providers/sessions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider, projectPath, initialMessage: title }),
        });
        const data = await response.json().catch(() => ({})) as { data?: { sessionId?: string } };
        if (!response.ok || !data.data?.sessionId) throw new Error(`${computer.name} did not open the session (${response.status}).`);
        indexFromPayload(computer.id, { sessionId: data.data.sessionId });
        return { sessionId: data.data.sessionId, provider };
    },
    // 폰이 보내는 것과 같은 값(sec-presets): 권한 방식은 폰의 보내기 기본 · 새 작업은 “새 세션 기본 모델”(폰이 새 세션 첫 말에 싣는 카탈로그 기본값)
    sendOptions: () => secretarySendOptions(),
    newSessionModel: async (provider) => (await providerModelsService.getProviderModels(provider as LLMProvider)).DEFAULT ?? null,
    // 말로 고른 모델 낱말 → 그 컴퓨터의 모델 목록에서 값(다른 컴퓨터면 그 컴퓨터에 묻는다 — 게이트웨이 모델은 컴퓨터마다 다르다)
    findModel: async (provider, token, ref) => {
        const computer = ref ? findRemoteComputer(ref.id) : null;
        const models = computer
            ? ((await remoteJson<{ data?: { models?: { OPTIONS?: Array<{ value: string; label?: string }> } } }>(computer, `/api/providers/${provider}/models`, fetch, 4_000)).data?.models)
            : await providerModelsService.getProviderModels(provider as LLMProvider);
        return matchModel(models?.OPTIONS ?? [], token);
    },
    log: (line) => console.log(line),
}));
// naru (M3): who this computer is, and what is waiting on it (computer rail).
const computerStatusDeps: ComputerStatusDependencies = {
    sessionsAwaitingApproval: () => listSessionsAwaitingApproval(),
    // naru: the list the chat composer and the deck read, minus sessions where
    // only background work runs — so a turn the CLI starts on its own to relay
    // a finished task is "working" here too, not "finished", before its first
    // reply reaches the runtime (2026-11-17).
    runningSessions: async () => (await sessionsService.listRunningSessions())
        .filter((entry) => !entry.background)
        .map((entry) => entry.sessionId),
    backgroundSessions: () => providerRuntimeService.listSessionsWithBackgroundWork(),
    finishedUnread: () => board.listFinishedUnread()
        .filter((item) => isRegisteredProjectPath(item.projectPath))
        .map((item) => {
            const session = sessionsDb.getSessionById(item.sessionId);
            return { ...item, title: session?.custom_name || item.purpose || null, provider: session?.provider || 'claude' };
        }),
};
app.use('/api/computer', createComputerRouter({
    store: { get: (key) => appConfigDb.get(key), set: (key, value) => appConfigDb.set(key, value) },
    version: RUNNING_VERSION ?? '0.0.0',
    authenticateToken,
    ...computerStatusDeps,
    isHub: () => listRemoteComputers().length > 0,
}));
// 음성 비서 첫 마디(sec-state): 폰이 받는 GET /api/computer/status와 같은 근원 — 이 컴퓨터의 상태(같은 함수)에 다른 컴퓨터의
// 상태를 허브가 합치는 꼴 그대로 합친다(같은 마감, 꺼진 컴퓨터는 기다리지 않는다).
setSecretaryStatus(async () => {
    const local = await readComputerStatus(computerStatusDeps);
    const remotes = (await Promise.all(answering(listRemoteComputers()).map((computer) => Promise.race([
        remoteJson(computer, '/api/computer/status').then((body) => ({ computer, body })),
        new Promise<null>((resolve) => { setTimeout(() => resolve(null), AGGREGATE_DEADLINE_MS).unref(); }),
    ]).catch(() => null)))).filter((x): x is { computer: ReturnType<typeof listRemoteComputers>[number]; body: unknown } => x !== null);
    const merged = mergeComputerStatus(local, remotes) as { sessionsAwaitingApproval: string[]; sessionsRunning: string[]; sessionsBackground: string[]; sessionsFinishedUnread: Array<{ sessionId: string; projectPath?: string | null }> };
    return { awaiting: merged.sessionsAwaitingApproval, running: [...merged.sessionsRunning, ...merged.sessionsBackground], finishedUnread: merged.sessionsFinishedUnread };
});

// 음성 비서 저장소 읽기(sec-repo): 허브가 다른 컴퓨터에게 묻는다 — 그 컴퓨터가 자기 저장소를 읽어 보낸다(GET /api/secretary/repos/local).
// 방금 답하지 않은 컴퓨터는 기다리지 않고(hub.health), 묻는 컴퓨터는 5초에서 끊는다 — 비서는 마지막 값으로 답한다.
setSecretaryRepoRemotes({
    list: () => listRemoteComputers().map((computer) => ({ id: computer.id, name: computer.name })),
    answering: () => answering(listRemoteComputers()).map((computer) => computer.id),
    fetch: async (id, timeoutMs) => {
        const computer = listRemoteComputers().find((entry) => entry.id === id);
        if (!computer) throw new Error('no such computer');
        return remoteJson(computer, '/api/secretary/repos/local', fetch, timeoutMs);
    },
});

// naru: Settings > Update. naru's version is this clone's git commit; the hub fetches GitHub
// (every 30 min, and on "Check") and sends the other computers the commits they miss.
// A computer on its own (no hub has introduced itself, e.g. a fresh open-source install)
// fetches its own clone's origin the same way; one under a hub waits for the hub's bundle.
const checksOrigin = () => listUpdateComputers().length > 0 || hubOrigin() === null;
const computerConfigStore = { get: (key: string) => appConfigDb.get(key), set: (key: string, value: string) => appConfigDb.set(key, value) };
const naruUpdate = createNaruUpdate({ repo: path.resolve(APP_ROOT, '..', '..'), port: SERVER_PORT });
// The hub brings the other computers to the version the user last updated to, once they answer.
const naruUpdateFollower = createUpdateFollower({
    update: naruUpdate,
    store: computerConfigStore,
    remoteComputers: () => listUpdateComputers(),
    remoteJson: (computer, remotePath) => remoteJson(computer, remotePath),
    remoteRequest: (computer, remotePath, init) => remoteRequest(computer, remotePath, init),
});
app.use('/api/naru-update', authenticateToken, createNaruUpdateRouter({
    update: naruUpdate,
    localComputer: () => {
        const info = readComputerInfo(computerConfigStore, RUNNING_VERSION ?? '0.0.0');
        return { id: info.id, name: info.name };
    },
    // The relayed computers plus the update-only ones (a laptop that does not join the hub's lists).
    remoteComputers: () => listUpdateComputers(),
    remoteJson: (computer, remotePath, timeoutMs) => remoteJson(computer, remotePath, fetch, timeoutMs),
    remoteRequest: (computer, remotePath, init) => remoteRequest(computer, remotePath, init),
    issueToken: (user, deviceId) => generateToken(user, { deviceId: deviceId ?? null }),
    follower: naruUpdateFollower,
    checksOrigin,
}));
setInterval(() => {
    if (checksOrigin()) void naruUpdate.target({ fetch: true }).catch(() => undefined);
}, 30 * 60_000).unref();
setInterval(() => void naruUpdateFollower.tick().catch(() => undefined), 2 * 60_000).unref();
setTimeout(() => void naruUpdateFollower.tick().catch(() => undefined), 60_000).unref();
// naru: after an update by an older update script, bring the desktop app along (it finishes writing "done" a moment after the restart).
for (const delay of [30_000, 150_000]) setTimeout(() => void naruUpdate.finishDesktop().catch(() => undefined), delay).unref();

// Authentication routes (public)
app.use('/api/auth', authRoutes);

// File Tree API Routes (protected)
app.use('/api/file-tree', authenticateToken, fileTreeRoutes);

// Projects API Routes (protected)
app.use('/api/projects', authenticateToken, projectModuleRoutes);

// Chat attachment upload/serving (global ~/.cloudcli/assets store, protected)
// naru (specs/file-transfer.md P2): signed download links first — they carry
// their own proof in the URL so the browser can fetch them natively, and they
// only answer /api/assets/d/:filename.
app.use('/api/assets', assetsPublicRoutes);
app.use('/api/assets', authenticateToken, assetsRoutes);

// Git API Routes (protected)
app.use('/api/git', authenticateToken, gitRoutes);
// naru (specs/git-project-add.md): per-computer GitHub auth, repo listing, Git project creation and remote linking.
app.use('/api/github', authenticateToken, githubRoutes);

// Git worktree management (protected)
app.use('/api/worktrees', authenticateToken, worktreesRoutes);

// TaskMaster API Routes (protected)
app.use('/api/taskmaster', authenticateToken, taskmasterRoutes);

// Commands API Routes (protected)
app.use('/api/commands', authenticateToken, commandsRoutes);

// Settings API Routes (protected)
app.use('/api/settings', authenticateToken, settingsRoutes);

app.use('/api/system', authenticateToken, systemRoutes);

app.use('/api/notifications', authenticateToken, notificationRoutes);

// User API Routes (protected)
app.use('/api/user', authenticateToken, userRoutes);
// naru (one-settings §2): default model, idle archive, limit resume, flow summary and browser use follow the hub.
const sharedSettings = createSharedSettingsSync();
app.use('/api/shared-settings', authenticateToken, createSharedSettingsRouter(sharedSettings));

// Plugins API Routes (protected)
app.use('/api/plugins', authenticateToken, pluginsRoutes);

// Browser MCP bridge API (local token protected)
app.use('/api/browser-use-mcp', browserUseMcpRoutes);
// naru-kit (provider-parity 단계 3): the naru-mcp bridge for Codex and Gemini; per-run token, this computer only.
app.use('/api/naru-mcp', createNaruKitRouter());

// Browser API Routes (protected)
app.use('/api/browser-use', authenticateToken, browserUseRoutes);

// Unified provider MCP routes (protected)
app.use('/api/providers', authenticateToken, providerRoutes);
app.use('/api/scheduled-messages', authenticateToken, scheduledMessagesRoutes);
// naru (M16, specs/channels.md): the mailbox — outside news the hub fetches from the
// user's own Cloudflare Worker; each item can start a conversation in its project.
const broadcastMailbox = () => {
    const payload = JSON.stringify({ kind: 'mailbox_updated', timestamp: new Date().toISOString() });
    connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(payload);
    });
};
const mailboxComputer = (projectPath: string) => {
    const computerId = ownerOfPath(projectPath);
    if (!computerId) return null;
    const computer = findRemoteComputer(computerId);
    if (!computer) throw new Error(`The computer for ${projectPath} is not connected to this hub.`);
    return computer;
};
const mailbox = createMailboxService({
    startSession: async ({ projectPath, title, content, userId, permissionMode }) => {
        const computer = mailboxComputer(projectPath);
        if (computer) {
            // The other computer's own "new conversation now" path (scheduled for this moment).
            const response = await remoteRequest(computer, '/api/scheduled-messages/new-chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content, title, projectPath, scheduledFor: new Date().toISOString() }),
            });
            const data = await response.json().catch(() => ({})) as { data?: { sessionId?: string } };
            if (!response.ok || !data.data?.sessionId) throw new Error(`${computer.name} did not start the conversation (${response.status}).`);
            return { sessionId: data.data.sessionId };
        }
        // A rule's automatic start has no pressing user: it runs as the account owner.
        const owner = userId || Number(userDb.getFirstUser()?.id);
        const session = sessionsService.createAppSession(await resolveNewChatProvider(owner), projectPath, title);
        void runDetachedChatTurn({ sessionId: session.sessionId, userId: owner, content, ...(permissionMode ? { options: { permissionMode } } : {}) }, { runtime: providerRuntimeService } as never)
            .catch((error: unknown) => console.warn('[mailbox] Could not run the first turn:', getErrorMessage(error)));
        return { sessionId: session.sessionId };
    },
    sessionProgress: async ({ sessionId, projectPath }) => {
        const computer = mailboxComputer(projectPath);
        if (computer) {
            const data = await remoteJson<{ status?: string; waiting?: string | null; summary?: { status?: string | null } | null; turns?: { head?: string | null }[] }>(
                computer, `/api/flow/sessions/${encodeURIComponent(sessionId)}/turns?summarize=0`);
            if (!data.turns?.length) return null;
            const finished = data.status === 'idle' || (data.status === 'mine' && data.waiting === 'confirm');
            return { finished, line: data.summary?.status ?? data.turns[data.turns.length - 1]?.head ?? null };
        }
        const flow = readSessionFlows([sessionId]).get(sessionId);
        const last = workLogDb.getLastTurn(sessionId);
        if (!flow || !last) return null;
        const digest = workLogDb.getDigest(sessionId);
        const summarized = Boolean(digest && digest.last_turn_index >= last.turn_index);
        const settled = flow.status === 'idle' || (flow.status === 'mine' && flow.waiting === 'confirm');
        // The summarizer writes its line ~20 s after a turn; wait for it a little before calling it done.
        const finished = settled && (summarized || Date.now() - Date.parse(last.ended_at) > 3 * 60_000);
        return { finished, line: (summarized ? digest?.status_line : null) ?? flow.lineText ?? last.head ?? null };
    },
    isRemoteProject: (projectPath) => Boolean(ownerOfPath(projectPath)),
    onChange: broadcastMailbox,
    onNewTodos: (items) => items.forEach((item) => notifyMailboxItem({
        itemId: item.id,
        source: [item.projectPath ? path.basename(item.projectPath) : null, item.channelName].filter(Boolean).join(' · ') || 'Mailbox',
        text: [item.label, item.title].filter(Boolean).join(' — '),
    })),
});
app.use('/api/mailbox', authenticateToken, createMailboxRouter(mailbox));

// naru (docs/specs/theming.md, P0a): theme packs — colours computed from a seed, served as CSS.
// P1: a computer that is not the hub keeps a copy of the hub's packs (theme.sync.ts).
app.use('/api/theme', authenticateToken, createThemeRouter({ fetchMissing: (id) => themeMirror.fetchMissing(id) }));
// P3 · P4: the theme board (drafts on the hub, passed through from other computers) and the app icon.
const themePreferences = createPreferenceSync();
/** The look this request's user wears (shared preferences): the app icon, and the deck's colours (deck.md §21). */
async function currentLookOf(request: express.Request): Promise<string | null> {
    const userId = Number((request as unknown as { user?: { id?: number } }).user?.id ?? NaN);
    if (!Number.isInteger(userId)) return null;
    const answer = await themePreferences.get(userId, null).catch(() => null);
    const look = (answer?.preferences as { uiStyle?: unknown } | undefined)?.uiStyle;
    return typeof look === 'string' ? look : null;
}
app.use('/api/theme', authenticateToken, createThemeBoardRouter({
  userIdOf: (request) => Number((request as unknown as { user?: { id?: number } }).user?.id ?? NaN) || null,
  currentLook: currentLookOf,
  forward: forwardToHub,
}));
themeMirror.start();
// The mailbox tools and the 통로 붙이기 skill go to naru sessions on this computer while it is connected.
setMailboxToolService(mailbox);
// naru (M13, browser-login §6.4): logins Claude handed to the user (card buttons).
app.use('/api/browser-login', authenticateToken, createBrowserLoginRouter());
// naru (M17, side-view.md §5.1): the side view's open/closed state and tabs per session.
app.use('/api/side-view', authenticateToken, createSideViewRouter());
setSideViewSender((text) => {
    connectedClients.forEach((client) => {
        if (client.readyState === WS_OPEN_STATE) client.send(text);
    });
});
// 다 했어요 sends its follow-up now rather than on the next 30-second queue poll.
setHandoffQueueKick(() => {
    void dispatchQueuedMessages(providerRuntimeService, { waitForRuns: false }).catch((error: unknown) => {
        console.warn('[browser-login] queued dispatch failed:', error instanceof Error ? error.message : error);
    });
});
// naru: multi-account credential vault, quota/reset lookup, and rotation policy (docs/specs/multi-account.md)
setPlanUsageRecordedListener('gemini', (usage) => providerAccountsService.recordActiveAccountUsage('gemini', usage));
setPlanUsageRecordedListener('claude', (usage) => providerAccountsService.recordActiveAccountUsage('claude', usage));
app.use('/api/provider-accounts', authenticateToken, createProviderAccountsRouter(providerAccountsService));

// naru: how much of the Claude / Gemini / Codex plan this computer's account has left
app.use('/api/plan-usage', authenticateToken, createPlanUsageRouter(planUsage, {
    gemini: geminiPlanUsage,
    codex: codexPlanUsage,
}, {
    getAccountPool: (provider) => providerAccountsService.getPoolView(provider),
}));

// Agent API Routes (uses API key authentication)
app.use('/api/agent', agentRoutes);

app.use('/api/voice', authenticateToken, voiceRoutes);

// Serve public files (like api-docs.html)
app.use(express.static(path.join(APP_ROOT, 'public'), {
    // naru (startup-speed S5): the bundled fonts (Pretendard 2 MB, preloaded by
    // every first screen) were re-checked on each load. Their names carry no
    // hash, so a week rather than for ever.
    setHeaders: (res, filePath) => {
        if (/[\\/]fonts[\\/][^\\/]+\.(woff2?|ttf)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=604800');
        }
    }
}));

// naru (startup-speed S4): the build's .br/.gz copies of hashed assets, when the browser takes them.
app.use('/assets', precompressedStatic(path.join(APP_ROOT, 'dist', 'assets')));

// Static files served after API routes
// Add cache control: HTML files should not be cached, but assets can be cached
app.use(express.static(path.join(APP_ROOT, 'dist'), {
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            // Prevent HTML caching to avoid service worker issues after builds
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
        } else if (filePath.match(/\.(js|css|woff2?|ttf|eot|svg|png|jpg|jpeg|gif|ico)$/)) {
            // Cache static assets for 1 year (they have hashed names)
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
    }
}));

// API Routes (protected)
// /api/config endpoint removed - no longer needed
// Frontend now uses window.location for WebSocket URLs

// Chat uploads live under /api/assets (server/modules/assets), which stores
// images and general files in the global ~/.cloudcli/assets folder.

// Serve React app for all other routes (excluding static files)
app.get('*', (req, res) => {
    // Skip requests for static assets (files with extensions)
    if (path.extname(req.path)) {
        return res.status(404).send('Not found');
    }

    // Only serve index.html for HTML routes, not for static assets
    // Static assets should already be handled by express.static middleware above
    const indexPath = path.join(APP_ROOT, 'dist', 'index.html');

    // Check if dist/index.html exists (production build available)
    if (fs.existsSync(indexPath)) {
        // Set no-cache headers for HTML to prevent service worker issues
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.sendFile(indexPath);
    } else {
        // In development, redirect to Vite dev server only if dist doesn't exist
        const redirectHost = getConnectableHost(req.hostname);
        res.redirect(`${req.protocol}://${redirectHost}:${VITE_PORT}`);
    }
});

// global error middleware must be last
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
      },
    });
  }

  console.error(err);

  return res.status(500).json({
    success: false,
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
    },
  });
});

const LOCAL_SERVER_MARKER_PATH = path.join(os.homedir(), '.cloudcli', 'local-server.json');

function getErrorCode(error: unknown): string | undefined {
    if (typeof error !== 'object' || error === null || !('code' in error)) {
        return undefined;
    }
    return String(error.code);
}

function getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function writeLocalServerMarker() {
    const marker = {
        pid: process.pid,
        host: HOST,
        port: Number.parseInt(String(SERVER_PORT), 10),
        url: `http://${DISPLAY_HOST}:${SERVER_PORT}`,
        installMode,
        appRoot: APP_ROOT,
        updatedAt: new Date().toISOString(),
    };

    await fsPromises.mkdir(path.dirname(LOCAL_SERVER_MARKER_PATH), { recursive: true });
    await fsPromises.writeFile(LOCAL_SERVER_MARKER_PATH, JSON.stringify(marker, null, 2), 'utf8');
}

async function removeLocalServerMarker() {
    try {
        const raw = await fsPromises.readFile(LOCAL_SERVER_MARKER_PATH, 'utf8');
        const marker = JSON.parse(raw);
        if (marker.pid && marker.pid !== process.pid) return;
    } catch (error) {
        if (getErrorCode(error) === 'ENOENT') return;
    }

    try {
        await fsPromises.unlink(LOCAL_SERVER_MARKER_PATH);
    } catch (error) {
        if (getErrorCode(error) !== 'ENOENT') {
            console.warn('[WARN] Could not remove local server marker:', getErrorMessage(error));
        }
    }
}

// Initialize database and start server
async function startServer() {
    try {
        // Initialize authentication database
        await initializeDatabase();

        // Configure Web Push (VAPID keys)
        configureWebPush();

        // Check if running in production mode (dist folder exists)
        const distIndexPath = path.join(APP_ROOT, 'dist', 'index.html');
        const isProduction = fs.existsSync(distIndexPath);

        // Log Claude implementation mode
        console.log(`${terminalTextStyles.info('[INFO]')} Using Claude Agents SDK for Claude integration`);
        console.log('');

        if (isProduction) {
            console.log(`${terminalTextStyles.info('[INFO]')} To run in production mode, go to http://${DISPLAY_HOST}:${SERVER_PORT}`);
        }

        console.log(`${terminalTextStyles.info('[INFO]')} To run in development mode with hot-module replacement, go to http://${DISPLAY_HOST}:${VITE_PORT}`);
   
        server.listen(SERVER_PORT, HOST, async () => {
            const appInstallPath = APP_ROOT;
            await writeLocalServerMarker().catch((error) => {
                console.warn('[WARN] Could not write local server marker:', error.message);
            });

            console.log('');
            console.log(terminalTextStyles.dim('═'.repeat(63)));
            console.log(`  ${terminalTextStyles.bright('naru server - Ready')}`);
            console.log(terminalTextStyles.dim('═'.repeat(63)));
            console.log('');
            console.log(`${terminalTextStyles.info('[INFO]')} Server URL:  ${terminalTextStyles.bright('http://' + DISPLAY_HOST + ':' + SERVER_PORT)}`);
            console.log(`${terminalTextStyles.info('[INFO]')} Installed at: ${terminalTextStyles.dim(appInstallPath)}`);
            console.log(`${terminalTextStyles.tip('[TIP]')}  Check this computer: node scripts/naru-doctor.mjs (repository root)`);
            console.log('');

            // Start watching the projects folder for changes
            await initializeSessionsWatcher();
            // naru (M10): prune and backfill the work log in the background.
            startWorkLog();
            // naru (M2): turns cut off by a server stop are resumed with "이어서".
            try {
                recoverInterruptedTurns();
            } catch (error) {
                console.error('[naru] Turn recovery failed:', error);
            }
            // naru (M12): background work the stop cut off is not run again, only noted on its session.
            try {
                const cut = collectInterruptedWork();
                if (cut.length) console.log('[naru] Background work cut off by the last stop:', cut.map((notice) => `${notice.sessionId} (${notice.tasks.length})`).join(', '));
            } catch (error) {
                console.error('[naru] Could not read the interrupted work list:', error);
            }
            // Sends anything that came due while the server was not running,
            // then keeps polling.
            // naru (2026-11-25): queued messages of other computers' sessions go to those computers.
            initializeScheduledMessageDispatcher(providerRuntimeService, { dispatchOtherQueuedMessages: () => dispatchRemoteQueuedMessages() });
            // naru (cross-model-subagents): run_agent — work handed to another AI as a hidden
            // sub-agent of the conversation, reported back by waking it.
            initializeCrossSubagents({
                runTurn: ({ sessionId, userId, content, options }) => runDetachedChatTurn({ sessionId, userId, content, options }, { runtime: providerRuntimeService } as never),
                hasRuntime: (provider) => providerRuntimeService.hasRuntime(provider),
                isProcessing: (sessionId) => chatRunRegistry.isProcessing(sessionId),
                hasBackgroundWork: (sessionId) => providerRuntimeService.hasBackgroundWork(sessionId),
                runEvents: (sessionId) => chatRunRegistry.getRun(sessionId)?.events ?? [],
                abort: async (provider, sessionId) => {
                    await providerRuntimeService.abort(provider, sessionId, {});
                    chatRunRegistry.completeRun(sessionId, { exitCode: 0, aborted: true });
                },
                pendingApprovals: (sessionId) => providerRuntimeService.getPendingApprovalsForSession(sessionId),
                onRunSettled: (listener) => { onRunSettled(listener); },
                // The parent's notification: it opens the conversation the user knows, not the hidden child.
                notify: (notice) => {
                    const parent = sessionsDb.getSessionById(notice.parentSessionId);
                    notifyUserIfEnabled({
                        userId: notice.userId,
                        event: createNotificationEvent({
                            provider: parent?.provider ?? notice.provider,
                            sessionId: notice.parentSessionId,
                            kind: notice.code === 'subagent.approval' ? 'action_required' : 'error',
                            code: notice.code,
                            meta: { subagentProvider: notice.provider, subagentRole: notice.role, detail: notice.detail, minutes: notice.minutes },
                            severity: notice.code === 'subagent.approval' ? 'warning' : 'error',
                            requiresUserAction: notice.code === 'subagent.approval',
                            dedupeKey: notice.dedupeKey,
                        } as never),
                    } as never);
                },
                broadcast: (event) => {
                    const payload = JSON.stringify(event);
                    connectedClients.forEach((client) => {
                        if (client.readyState === WS_OPEN_STATE) client.send(payload);
                    });
                },
                resolveModel: async (provider, requested) => {
                    const catalog = await providerModelsService.getProviderModels(provider).catch(() => null);
                    const options = catalog?.OPTIONS ?? [];
                    const choices = options.map((option) => option.value);
                    if (!requested) return { model: null, choices };
                    const wanted = requested.toLowerCase();
                    const exact = options.find((option) => option.value.toLowerCase() === wanted);
                    const loose = exact ?? options.find((option) => option.value.toLowerCase().includes(wanted) || String(option.label ?? '').toLowerCase().includes(wanted));
                    // An empty catalog (not read yet): pass the name through and let the AI judge it.
                    return { model: loose?.value ?? (options.length ? null : requested), choices };
                },
            });
            // naru (M16): fetch the mailbox every minute (only once it is connected).
            const mailboxTick = () => void mailbox.tick().catch((error: unknown) => console.warn('[mailbox] poll failed:', getErrorMessage(error)));
            setInterval(mailboxTick, 60_000).unref();
            mailboxTick();
            // naru (M13): login requests close after 30 minutes of waiting.
            startHandoffExpiry();
            // naru (native-commands.md 단계 C): Gemini gets naru's tools per conversation through
            // agy's ACP server, so what naru once wrote into agy's own MCP config comes out.
            void removeNaruAgyMcpEntries()
                .then((removed) => {
                    if (removed.length) console.log(`[Gemini] removed naru's entries from agy's MCP config: ${removed.join(', ')}`);
                })
                .catch((error) => {
                    console.warn('[Gemini] Could not tidy agy\'s MCP config:', getErrorMessage(error));
                });
            // naru (M13): the browser tools live in naru's SDK MCP now; drop the old user-scope entry.
            void browserUseService.removeLegacyUserMcp().catch((error) => {
                console.warn('[Browser] Could not check for the old naru-browser MCP entry:', getErrorMessage(error));
            });
            // naru: hide sessions that went idle (including while the server was down).
            initializeIdleSessionArchiver();
            // naru (M7): relay other computers' notifications as web push; learn their ids.
            startHubNotifications(getHubDeviceId());
            void warmHubIndex();
            // naru (one-list): a computer renamed on its own is renamed here too (every list and app follows).
            const followHubSettings = () => void sharedSettings.sync().catch(() => null);
            setTimeout(followHubSettings, 15_000).unref?.();
            setInterval(followHubSettings, 30_000).unref?.();
            const followNames = () => void refreshRemoteNames().catch(() => 0);
            setTimeout(followNames, 20_000).unref?.();
            setInterval(followNames, 5 * 60_000).unref?.();
            // naru: check for a newer release once shortly after boot so short sessions still see the update banner.
            setTimeout(() => {
                if (checksOrigin()) void naruUpdate.target({ fetch: true }).catch(() => undefined);
            }, 5_000).unref?.();
            // naru (specs/file-transfer.md P1): nothing used to delete a stored
            // asset, so ~/.cloudcli/assets only ever grew.
            startAssetsRetention();
            // naru (M15, specs/deck.md §12.1): a newer deck plugin in this clone goes to the Elgato app.
            startDeckPluginSync(APP_ROOT);
            // 음성 비서: 두뇌를 미리 띄우고 데운다(설정의 길). 죽으면 다시 띄운다.
            secretary.start();
            secretaryLearner.start();
            // 때가 된 약속(sec-ledger-alert B6): 5분마다 한가한지 보고 하나 꺼낸다(말을 안 걸어도 때는 지난다)
            secretaryDue.start();
            trackMemoryUsage();
            projectMemory.start();

            // Start server-side plugin processes for enabled plugins
            startEnabledPluginServers().catch(err => {
                console.error('[Plugins] Error during startup:', err.message);
            });
        });

        await closeSessionsWatcher();
        closeScheduledMessageDispatcher();
        closeIdleSessionArchiver();
        // Clean up plugin processes on shutdown
        const shutdownRuntimeServices = async () => {
            // naru (M12): the processes stopped below must not erase the list of what they were doing.
            freezeOutstandingWork();
            // naru (naru-turn T2): end Codex/Gemini processes without recording their turns as over.
            providerRuntimeService.shutdownRuns();
            // 음성 비서의 두뇌 프로세스를 닫는다.
            secretary.close();
            secretaryLanes.close();
            projectMemory.close();
            closeSecretaryAuxBrains();
            // naru (M13): stop live captures and the Aside process.
            stopHandoffExpiry();
            stopSideView();
            closeBrowserLive();
            try {
                await browserUseService.stopAllSessions();
            } catch (err) {
                console.error('[Browser] Error stopping sessions during shutdown:', getErrorMessage(err));
            }
            try {
                await stopAllPlugins();
            } catch (err) {
                console.error('[Plugins] Error stopping plugins during shutdown:', getErrorMessage(err));
            }
            try {
                await removeLocalServerMarker();
            } catch (err) {
                console.error('[Local Server] Error removing server marker during shutdown:', getErrorMessage(err));
            }
            process.exit(0);
        };
        process.on('SIGTERM', () => void shutdownRuntimeServices());
        process.on('SIGINT', () => void shutdownRuntimeServices());
    } catch (error) {
        console.error('[ERROR] Failed to start server:', error);
        process.exit(1);
    }
}

startServer();
