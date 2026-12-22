import i18n from '@/modules/i18n/config';

/**
 * Centralized tool configuration registry
 * Defines display behavior for all tool types 
 */

export type ToolDisplayConfig = {
  input: {
    type: 'one-line' | 'collapsible' | 'plan' | 'hidden';
    // One-line config
    icon?: string;
    label?: string;
    getValue?: (input: any) => string;
    getSecondary?: (input: any) => string | undefined;
    action?: 'copy' | 'open-file' | 'jump-to-results' | 'none';
    style?: string;
    wrapText?: boolean;
    colorScheme?: {
      primary?: string;
      secondary?: string;
      background?: string;
      border?: string;
      icon?: string;
    };
    // Collapsible config
    title?: string | ((input: any) => string);
    defaultOpen?: boolean;
    contentType?: 'diff' | 'markdown' | 'file-list' | 'todo-list' | 'text' | 'task' | 'question-answer';
    getContentProps?: (input: any, helpers?: any) => any;
    actionButton?: 'file-button' | 'none';
  };
  result?: {
    hidden?: boolean;
    hideOnSuccess?: boolean;
    type?: 'one-line' | 'collapsible' | 'plan' | 'special';
    title?: string | ((result: any) => string);
    defaultOpen?: boolean;
    // Special result handlers
    contentType?: 'markdown' | 'file-list' | 'todo-list' | 'text' | 'success-message' | 'task' | 'question-answer';
    getMessage?: (result: any) => string;
    getContentProps?: (result: any) => any;
  };
};

/**
 * Input keys that identify what a call operated on, most specific first. Used
 * to summarize a tool this registry has no entry for.
 */
const DESCRIPTIVE_INPUT_KEYS = [
  'command', 'commandline', 'cmd', 'file_path', 'path', 'filepath', 'targetfile',
  'pattern', 'query', 'url', 'prompt', 'description', 'toolsummary',
  'message', 'name', 'imagename', 'selector', 'text', 'skill', 'action', 'id',
] as const;

/** Builds a one-line summary of an unmapped tool's input. */
function summarizeToolInput(input: unknown): string {
  if (typeof input === 'string') {
    return input.length > 80 ? `${input.slice(0, 80)}…` : input || 'Parameters';
  }
  if (!input || typeof input !== 'object') {
    return 'Parameters';
  }

  const record = input as Record<string, unknown>;
  const byLowerKey = new Map<string, unknown>();
  for (const [key, value] of Object.entries(record)) {
    const lower = key.toLowerCase();
    if (!byLowerKey.has(lower)) {
      byLowerKey.set(lower, value);
    }
  }
  for (const key of DESCRIPTIVE_INPUT_KEYS) {
    const value = byLowerKey.get(key);
    if (typeof value === 'string' && value.trim()) {
      const single = value.replace(/\s+/g, ' ').trim();
      return single.length > 80 ? `${single.slice(0, 80)}…` : single;
    }
  }

  const keys = Object.keys(record);
  return keys.length > 0 ? keys.slice(0, 3).join(', ') : 'Parameters';
}

/**
 * Turns a namespaced MCP tool id into something readable.
 *
 * Providers name MCP tools `mcp__<server>__<tool>`, which is accurate and
 * unreadable. The tool part is the action; the server is context.
 *
 * Used by chat's ToolRenderer to label every tool row.
 */
/**
 * Headers for the surfaces every provider is normalized onto.
 *
 * The canonical tool names are Claude's, so a Codex plan update would otherwise
 * announce itself as `TodoWrite`. Naming the surface instead of the tool keeps
 * the two providers reading as one product.
 */
const UNIFIED_TOOL_LABELS: Record<string, string> = {
  TodoWrite: 'Checklist',
  TodoRead: 'Checklist',
  AskUserQuestion: 'Question',
};

export function formatToolDisplayName(toolName: string): string {
  const unifiedLabel = UNIFIED_TOOL_LABELS[toolName];
  if (unifiedLabel) {
    return unifiedLabel;
  }

  const mcpMatch = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/.exec(toolName);
  if (!mcpMatch) {
    return toolName;
  }
  return `${mcpMatch[2]} (${mcpMatch[1]})`;
}


/** A tool result's text, whatever shape the provider sent it in. */
function resultText(result: any): string {
  const content = result?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((part: any) => (typeof part?.text === 'string' ? part.text : '')).join('\n');
  return content == null ? '' : JSON.stringify(content);
}

/**
 * naru (claude-tools.md §4): what a SendMessage came to, in one phrase. naru
 * answers a message for a resting conversation itself ("Done, not an error: …
 * kept your message as a note"); Claude's own delivery answers with JSON.
 */
export function sendMessageOutcome(result: any): { title: string; text: string } {
  const raw = resultText(result).replace(/^PreToolUse:\w+ hook error:\s*/, '').trim();
  if (/^Done, not an error:/.test(raw)) {
    const text = raw.replace(/^Done, not an error:\s*/, '');
    if (/started a new conversation/.test(text)) return { title: i18n.t('chat:naruToolOutcome.startedNewChat'), text };
    if (/handed this to/.test(text)) return { title: i18n.t('chat:naruToolOutcome.handedOver'), text };
    return { title: i18n.t('chat:naruToolOutcome.leftAsNote'), text };
  }
  if (/^Not sent:/.test(raw)) return { title: i18n.t('chat:naruToolOutcome.notSent'), text: raw.replace(/^Not sent:\s*/, '') };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'success' in parsed) {
      return { title: parsed.success ? i18n.t('chat:naruToolOutcome.sent') : i18n.t('chat:naruToolOutcome.failedSend'), text: String(parsed.message ?? '') };
    }
  } catch {
    // not JSON
  }
  return { title: result?.isError ? i18n.t('chat:naruToolOutcome.failedSend') : i18n.t('chat:naruToolOutcome.sent'), text: raw };
}

/** Where a published page lives and which version it is, from Artifact's answer. */
export function artifactOutcome(result: any): { title: string; url: string | null; text: string } {
  const text = resultText(result).trim();
  const url = text.match(/https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/)?.[0] ?? null;
  const version = text.match(/\(Version (\d+)/)?.[1];
  const verb = /^Updated/.test(text)
    ? i18n.t('chat:naruToolOutcome.artifactUpdated')
    : /^Published/.test(text)
      ? i18n.t('chat:naruToolOutcome.artifactPublished')
      : url
        ? i18n.t('chat:naruToolOutcome.artifactPage')
        : i18n.t('chat:naruToolOutcome.artifactResult');
  return { title: version ? i18n.t('chat:naruToolOutcome.artifactVersion', { verb, version }) : verb, url, text };
}

const SEND_TARGET_SUFFIX = /\s*\[[^\]]*\]\s*$/;

export const TOOL_CONFIGS: Record<string, ToolDisplayConfig> = {
  // ============================================================================
  // COMMAND TOOLS
  // ============================================================================

  Bash: {
    input: {
      type: 'one-line',
      icon: 'terminal',
      getValue: (input) => input.command,
      getSecondary: (input) => input.description,
      action: 'copy',
      style: 'terminal',
      wrapText: true,
      colorScheme: {
        primary: 'text-green-400 font-mono',
        secondary: 'text-gray-400',
        background: '',
        border: 'border-green-500 dark:border-green-400',
        icon: 'text-green-500 dark:text-green-400'
      }
    },
    result: {
      hideOnSuccess: true,
      type: 'special'
    }
  },

  // Claude exposes a separate PowerShell tool on Windows. It is the same
  // interaction as Bash, so it gets the same command row rather than falling
  // through to the generic parameter dump.
  PowerShell: {
    input: {
      type: 'one-line',
      icon: 'terminal',
      getValue: (input) => input.command,
      getSecondary: (input) => input.description,
      action: 'copy',
      style: 'terminal',
      wrapText: true,
      colorScheme: {
        primary: 'text-green-400 font-mono',
        secondary: 'text-gray-400',
        background: '',
        border: 'border-green-500 dark:border-green-400',
        icon: 'text-green-500 dark:text-green-400'
      }
    },
    result: {
      hideOnSuccess: true,
      type: 'special'
    }
  },

  // ============================================================================
  // WEB TOOLS
  // ============================================================================

  WebSearch: {
    input: {
      type: 'one-line',
      label: 'Search',
      getValue: (input) => input.query || '',
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-sky-400 dark:border-sky-500',
        icon: 'text-sky-500 dark:text-sky-400'
      }
    },
    result: {
      type: 'collapsible',
      title: 'Search results',
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (result) => ({ content: String(result?.content || ''), format: 'plain' })
    }
  },

  WebFetch: {
    input: {
      type: 'one-line',
      label: 'Fetch',
      getValue: (input) => input.url || '',
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-sky-400 dark:border-sky-500',
        icon: 'text-sky-500 dark:text-sky-400'
      }
    },
    result: {
      type: 'collapsible',
      title: 'Fetched page',
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (result) => ({ content: String(result?.content || ''), format: 'plain' })
    }
  },

  // ============================================================================
  // naru (claude-tools.md §4): other conversations, pages
  // ============================================================================

  SendMessage: {
    input: {
      type: 'one-line',
      get label() { return i18n.t('chat:naruToolOutcome.sendToOtherChat'); },
      getValue: (input) => String(input?.to ?? '').replace(SEND_TARGET_SUFFIX, ''),
      getSecondary: (input) => {
        const text = String(input?.summary || input?.message || '').replace(/\s+/g, ' ').trim();
        return text.length > 80 ? `${text.slice(0, 80)}…` : text || undefined;
      },
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-teal-400 dark:border-teal-500',
        icon: 'text-teal-500 dark:text-teal-400'
      }
    },
    result: {
      type: 'collapsible',
      title: (result) => sendMessageOutcome(result).title,
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (result) => ({ content: sendMessageOutcome(result).text, format: 'plain' })
    }
  },

  ListAgents: {
    input: {
      type: 'one-line',
      get label() { return i18n.t('chat:naruToolOutcome.chatListLabel'); },
      getValue: () => i18n.t('chat:naruToolOutcome.chatListReachable'),
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-teal-400 dark:border-teal-500',
        icon: 'text-teal-500 dark:text-teal-400'
      }
    },
    result: {
      type: 'collapsible',
      title: (result) => {
        const live = resultText(result).match(/Peer sessions \((\d+)\)/)?.[1];
        return live ? i18n.t('chat:naruToolOutcome.chatListOpenCount', { count: Number(live) }) : i18n.t('chat:naruToolOutcome.chatListLabel');
      },
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (result) => ({ content: resultText(result), format: 'plain' })
    }
  },

  Artifact: {
    input: {
      type: 'one-line',
      get label() { return i18n.t('chat:naruToolOutcome.artifactLabel'); },
      getValue: (input) => {
        const action = String(input?.action || 'publish');
        if (action !== 'publish') {
          const key = `chat:naruToolOutcome.artifactActions.${action}`;
          return i18n.exists(key) ? i18n.t(key) : action;
        }
        const file = String(input?.file_path || '').split(/[\\/]/).pop() || '';
        return String(input?.title || '') || file || i18n.t('chat:naruToolOutcome.artifactPublish');
      },
      getSecondary: (input) => (input?.description ? String(input.description) : undefined),
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-amber-400 dark:border-amber-500',
        icon: 'text-amber-500 dark:text-amber-400'
      }
    },
    result: {
      type: 'collapsible',
      title: (result) => artifactOutcome(result).title,
      defaultOpen: false,
      contentType: 'markdown',
      getContentProps: (result) => {
        const { url, text } = artifactOutcome(result);
        return { content: url ? `[${i18n.t('chat:naruToolOutcome.artifactOpenPage')}](${url})\n\n${text}` : text };
      }
    }
  },

  // ============================================================================
  // FILE OPERATION TOOLS
  // ============================================================================

  Read: {
    input: {
      type: 'one-line',
      label: 'Read',
      getValue: (input) => input.file_path || '',
      action: 'open-file',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        background: '',
        border: 'border-gray-300 dark:border-gray-600',
        icon: 'text-gray-500 dark:text-gray-400'
      }
    },
    result: {
      hidden: true
    }
  },

  Edit: {
    input: {
      type: 'collapsible',
      title: (input) => {
        const filename = input.file_path?.split('/').pop() || input.file_path || 'file';
        return `${filename}`;
      },
      defaultOpen: false,
      contentType: 'diff',
      actionButton: 'none',
      getContentProps: (input) => ({
        oldContent: input.old_string,
        newContent: input.new_string,
        filePath: input.file_path,
        badge: 'Edit',
        badgeColor: 'gray'
      })
    },
    result: {
      hideOnSuccess: true
    }
  },

  Write: {
    input: {
      type: 'collapsible',
      title: (input) => {
        const filename = input.file_path?.split('/').pop() || input.file_path || 'file';
        return `${filename}`;
      },
      defaultOpen: false,
      contentType: 'diff',
      actionButton: 'none',
      getContentProps: (input) => ({
        oldContent: '',
        newContent: input.content,
        filePath: input.file_path,
        badge: 'New',
        badgeColor: 'green'
      })
    },
    result: {
      hideOnSuccess: true
    }
  },

  ApplyPatch: {
    input: {
      type: 'collapsible',
      title: (input) => {
        const filename = input.file_path?.split('/').pop() || input.file_path || 'file';
        return `${filename}`;
      },
      defaultOpen: false,
      contentType: 'diff',
      actionButton: 'none',
      getContentProps: (input) => ({
        oldContent: input.old_string,
        newContent: input.new_string,
        filePath: input.file_path,
        badge: 'Patch',
        badgeColor: 'gray'
      })
    },
    result: {
      hideOnSuccess: true
    }
  },

  // ============================================================================
  // SEARCH TOOLS
  // ============================================================================

  Grep: {
    input: {
      type: 'one-line',
      label: 'Grep',
      getValue: (input) => input.pattern,
      getSecondary: (input) => input.path ? `in ${input.path}` : undefined,
      action: 'jump-to-results',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        secondary: 'text-gray-500 dark:text-gray-400',
        background: '',
        border: 'border-gray-400 dark:border-gray-500',
        icon: 'text-gray-500 dark:text-gray-400'
      }
    },
    result: {
      type: 'collapsible',
      defaultOpen: false,
      title: (result) => {
        const toolData = result.toolUseResult || {};
        const count = toolData.numFiles || toolData.filenames?.length || 0;
        if (count > 0 || result.toolUseResult) {
          return `Found ${count} ${count === 1 ? 'file' : 'files'}`;
        }
        return 'Search results';
      },
      contentType: 'file-list',
      getContentProps: (result) => {
        const toolData = result.toolUseResult || {};
        return {
          files: toolData.filenames || [],
          fallbackText: typeof result?.content === 'string' ? result.content : undefined,
        };
      }
    }
  },

  Glob: {
    input: {
      type: 'one-line',
      label: 'Glob',
      getValue: (input) => input.pattern,
      getSecondary: (input) => input.path ? `in ${input.path}` : undefined,
      action: 'jump-to-results',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        secondary: 'text-gray-500 dark:text-gray-400',
        background: '',
        border: 'border-gray-400 dark:border-gray-500',
        icon: 'text-gray-500 dark:text-gray-400'
      }
    },
    result: {
      type: 'collapsible',
      defaultOpen: false,
      title: (result) => {
        const toolData = result.toolUseResult || {};
        const count = toolData.numFiles || toolData.filenames?.length || 0;
        if (count > 0 || result.toolUseResult) {
          return `Found ${count} ${count === 1 ? 'file' : 'files'}`;
        }
        return 'Results';
      },
      contentType: 'file-list',
      getContentProps: (result) => {
        const toolData = result.toolUseResult || {};
        return {
          files: toolData.filenames || [],
          fallbackText: typeof result?.content === 'string' ? result.content : undefined,
        };
      }
    }
  },

  // ============================================================================
  // TODO TOOLS
  // ============================================================================

  // Every provider's running checklist normalizes onto this tool — Claude's
  // TodoWrite and its incremental Task tracker, Codex's update_plan and
  // todo_list — so one renderer covers all of them.
  TodoWrite: {
    input: {
      type: 'collapsible',
      // Naming the step in flight makes a collapsed checklist say what the
      // agent is doing right now, not just how far along it is.
      title: (input) => {
        const todos = Array.isArray(input?.todos) ? input.todos : [];
        if (todos.length === 0) {
          return 'Updating checklist';
        }

        const done = todos.filter((todo: any) => todo?.status === 'completed').length;
        const active = todos.find((todo: any) => todo?.status === 'in_progress');
        if (active) {
          return `${String(active.activeForm || active.content)} — ${done}/${todos.length}`;
        }
        return done === todos.length
          ? `Done — ${done}/${todos.length}`
          : `${done}/${todos.length} done`;
      },
      defaultOpen: true,
      contentType: 'todo-list',
      getContentProps: (input) => ({
        todos: input.todos
      })
    },
    // The checklist itself already shows the new state, so a separate
    // acknowledgement row would only repeat it. Failures still surface.
    result: {
      hideOnSuccess: true
    }
  },

  TodoRead: {
    input: {
      type: 'one-line',
      label: 'TodoRead',
      getValue: () => 'reading list',
      action: 'none',
      colorScheme: {
        primary: 'text-gray-500 dark:text-gray-400',
        border: 'border-violet-400 dark:border-violet-500'
      }
    },
    result: {
      type: 'collapsible',
      contentType: 'todo-list',
      getContentProps: (result) => {
        try {
          const content = String(result.content || '');
          let todos = null;
          if (content.startsWith('[')) {
            todos = JSON.parse(content);
          }
          return { todos, isResult: true };
        } catch (e) {
          console.warn('Failed to parse todo list content:', e);
          return { todos: [], isResult: true };
        }
      }
    }
  },

  // ============================================================================
  // TASK TOOLS (TaskCreate, TaskUpdate, TaskList, TaskGet)
  // ============================================================================

  TaskCreate: {
    input: {
      type: 'one-line',
      label: 'Task',
      getValue: (input) => input.subject || 'Creating task',
      getSecondary: (input) => input.status || undefined,
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-violet-400 dark:border-violet-500',
        icon: 'text-violet-500 dark:text-violet-400'
      }
    },
    result: {
      hideOnSuccess: true
    }
  },

  TaskUpdate: {
    input: {
      type: 'one-line',
      label: 'Task',
      getValue: (input) => {
        const parts = [];
        if (input.taskId) parts.push(`#${input.taskId}`);
        if (input.status) parts.push(input.status);
        if (input.subject) parts.push(`"${input.subject}"`);
        return parts.join(' → ') || 'updating';
      },
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-violet-400 dark:border-violet-500',
        icon: 'text-violet-500 dark:text-violet-400'
      }
    },
    result: {
      hideOnSuccess: true
    }
  },

  TaskList: {
    input: {
      type: 'one-line',
      label: 'Tasks',
      getValue: () => 'listing tasks',
      action: 'none',
      colorScheme: {
        primary: 'text-gray-500 dark:text-gray-400',
        border: 'border-violet-400 dark:border-violet-500',
        icon: 'text-violet-500 dark:text-violet-400'
      }
    },
    result: {
      type: 'collapsible',
      defaultOpen: true,
      title: 'Task list',
      contentType: 'task',
      getContentProps: (result) => ({
        content: String(result?.content || '')
      })
    }
  },

  TaskGet: {
    input: {
      type: 'one-line',
      label: 'Task',
      getValue: (input) => input.taskId ? `#${input.taskId}` : 'fetching',
      action: 'none',
      colorScheme: {
        primary: 'text-gray-700 dark:text-gray-300',
        border: 'border-violet-400 dark:border-violet-500',
        icon: 'text-violet-500 dark:text-violet-400'
      }
    },
    result: {
      type: 'collapsible',
      defaultOpen: true,
      title: 'Task details',
      contentType: 'task',
      getContentProps: (result) => ({
        content: String(result?.content || '')
      })
    }
  },

  // ============================================================================
  // SUBAGENT TASK TOOL
  // ============================================================================

  // Claude's async subagent tool. A row that actually spawned an agent is
  // rendered by SubagentPanel; this config only supplies the name and preview
  // used by tool grouping.
  Agent: {
    input: {
      type: 'collapsible',
      title: (input) => input.description || input.subagent_type || 'Subagent',
      defaultOpen: false,
      contentType: 'markdown',
      getContentProps: (input) => ({ content: input.prompt || '' })
    },
    result: {
      hideOnSuccess: true
    }
  },

  Task: {
    input: {
      type: 'collapsible',
      title: (input) => {
        const subagentType = input.subagent_type || 'Agent';
        const description = input.description || 'Running task';
        return `Subagent / ${subagentType}: ${description}`;
      },
      defaultOpen: false,
      contentType: 'markdown',
      getContentProps: (input) => {
        // If only prompt exists (and required fields), show just the prompt
        // Otherwise show all available fields
        const hasOnlyPrompt = input.prompt &&
          !input.model &&
          !input.resume;

        if (hasOnlyPrompt) {
          return {
            content: input.prompt || ''
          };
        }

        // Format multiple fields
        const parts = [];

        if (input.model) {
          parts.push(`**Model:** ${input.model}`);
        }

        if (input.prompt) {
          parts.push(`**Prompt:**\n${input.prompt}`);
        }

        if (input.resume) {
          parts.push(`**Resuming from:** ${input.resume}`);
        }

        return {
          content: parts.join('\n\n')
        };
      },
      colorScheme: {
        border: 'border-purple-500 dark:border-purple-400',
        icon: 'text-purple-500 dark:text-purple-400'
      }
    },
    result: {
      type: 'collapsible',
      title: 'Subagent result',
      defaultOpen: false,
      contentType: 'markdown',
      getContentProps: (result) => {
        // Handle agent results which may have complex structure
        if (result && result.content) {
          let content = result.content;
          // If content is a JSON string, try to parse it (agent results may arrive serialized)
          if (typeof content === 'string') {
            try {
              const parsed = JSON.parse(content);
              if (Array.isArray(parsed)) {
                content = parsed;
              }
            } catch {
              // Not JSON — use as-is
              return { content };
            }
          }
          // If content is an array (typical for agent responses with multiple text blocks)
          if (Array.isArray(content)) {
            const textContent = content
              .filter((item: any) => item.type === 'text')
              .map((item: any) => item.text)
              .join('\n\n');
            return { content: textContent || 'No response text' };
          }
          return { content: String(content) };
        }
        // Fallback to string representation
        return { content: String(result || 'No response') };
      }
    }
  },

  // ============================================================================
  // INTERACTIVE TOOLS
  // ============================================================================

  // Both providers normalize the ask-the-user round trip onto this tool —
  // Claude's AskUserQuestion and Codex's request_user_input — and the backend
  // folds the chosen answers into the input, so the question and the answer
  // render as one card instead of a question card and an opaque result blob.
  AskUserQuestion: {
    input: {
      type: 'collapsible',
      // A single answered question puts the choice straight in the header;
      // that is the part the user came back to read.
      title: (input: any) => {
        const questions = Array.isArray(input?.questions) ? input.questions : [];
        const answers = input?.answers || {};
        if (questions.length === 1) {
          const header = questions[0]?.header || 'Question';
          const answer = answers[questions[0]?.question];
          return answer ? `${header} — ${answer}` : header;
        }

        const answered = questions.filter((question: any) => answers[question?.question]).length;
        return answered > 0
          ? `${questions.length} questions — ${answered} answered`
          : `${questions.length} questions`;
      },
      defaultOpen: true,
      contentType: 'question-answer',
      getContentProps: (input: any) => ({
        questions: input.questions || [],
        answers: input.answers || {}
      }),
    },
    // The result only restates the selection the input now carries.
    result: {
      hideOnSuccess: true
    }
  },

  // ============================================================================
  // PLAN TOOLS
  // ============================================================================

  exit_plan_mode: {
    input: {
      type: 'plan',
      title: 'Implementation plan',
      defaultOpen: true,
      contentType: 'markdown',
      getContentProps: (input) => ({
        content: input.plan?.replace(/\\n/g, '\n') || input.plan
      })
    },
    result: {
      hidden: true
    }
  },

  // Also register as ExitPlanMode (the actual tool name used by Claude)
  ExitPlanMode: {
    input: {
      type: 'plan',
      title: 'Implementation plan',
      defaultOpen: true,
      contentType: 'markdown',
      getContentProps: (input) => ({
        content: input.plan?.replace(/\\n/g, '\n') || input.plan
      })
    },
    result: {
      hidden: true
    }
  },

  // An `exec` row only survives translation when nothing in the script was
  // recognized, so show the script as code instead of pretending it is a
  // command that ran.
  exec: {
    input: {
      type: 'collapsible',
      title: 'Sandbox script',
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (input) => ({
        content: typeof input === 'string' ? input : JSON.stringify(input, null, 2),
        format: 'code'
      })
    },
    result: {
      type: 'collapsible',
      title: 'Output',
      contentType: 'text',
      getContentProps: (result) => ({ content: String(result?.content || ''), format: 'plain' })
    }
  },

  mcp__naru__naru_tool: {
    input: {
      type: 'collapsible',
      title: (input) => (typeof input?.action === 'string' && input.action.trim() ? input.action.trim() : summarizeToolInput(input)),
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (input) => ({
        content: typeof input === 'string' ? input : JSON.stringify(input, null, 2),
        format: 'code'
      })
    },
    result: {
      type: 'collapsible',
      title: 'Output',
      contentType: 'text',
      getContentProps: (result) => ({
        content: typeof result?.content === 'string' ? result.content : JSON.stringify(result?.content ?? '', null, 2),
        format: 'plain'
      })
    }
  },

  mcp__naru__naru_confirm: {
    input: {
      type: 'collapsible',
      title: (input) => (typeof input?.action === 'string' && input.action.trim() ? input.action.trim() : summarizeToolInput(input)),
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (input) => ({
        content: typeof input === 'string' ? input : JSON.stringify(input, null, 2),
        format: 'code'
      })
    },
    result: {
      type: 'collapsible',
      title: 'Output',
      contentType: 'text',
      getContentProps: (result) => ({
        content: typeof result?.content === 'string' ? result.content : JSON.stringify(result?.content ?? '', null, 2),
        format: 'plain'
      })
    }
  },

  // ============================================================================
  // DEFAULT FALLBACK
  // ============================================================================

  Default: {
    input: {
      type: 'collapsible',
      // A tool with no config still deserves a line that says what it did.
      // Every row reading "Parameters" is what made unmapped provider tools
      // unreadable in the transcript.
      title: (input) => summarizeToolInput(input),
      defaultOpen: false,
      contentType: 'text',
      getContentProps: (input) => ({
        content: typeof input === 'string' ? input : JSON.stringify(input, null, 2),
        format: 'code'
      })
    },
    result: {
      type: 'collapsible',
      title: 'Output',
      contentType: 'text',
      getContentProps: (result) => {
        let content = result?.content || '';

        // Handle MCP format: array of objects with type and text fields
        if (typeof content === 'string') {
          try {
            const parsed = JSON.parse(content);
            if (Array.isArray(parsed)) {
              const textParts = parsed
                .filter((p: any) => p.type === 'text' && p.text)
                .map((p: any) => p.text);
              if (textParts.length > 0) {
                content = textParts.join('\n');
              }
            }
          } catch {
            // Not JSON or not MCP format, use as-is
          }
        } else if (Array.isArray(content)) {
          const textParts = content
            .filter((p: any) => p.type === 'text' && p.text)
            .map((p: any) => p.text);
          if (textParts.length > 0) {
            content = textParts.join('\n');
          } else {
            content = JSON.stringify(content, null, 2);
          }
        } else if (typeof content === 'object' && content !== null) {
          content = JSON.stringify(content, null, 2);
        }

        return {
          content: String(content),
          format: 'plain'
        };
      }
    }
  }
};

/**
 * Get configuration for a tool, with fallback to default
 */
export function getToolConfig(toolName: string): ToolDisplayConfig {
  return TOOL_CONFIGS[toolName] || TOOL_CONFIGS.Default;
}

/**
 * Check if a tool result should be hidden
 */
export function shouldHideToolResult(toolName: string, toolResult: any): boolean {
  const config = getToolConfig(toolName);

  if (!config.result) return false;

  // Hidden/success-only configs suppress noisy successful output, but errors
  // still need to be visible so failed tool calls are diagnosable.
  if (toolResult?.isError) return false;

  // Always hidden
  if (config.result.hidden) return true;

  // Hide on success only
  if (config.result.hideOnSuccess && toolResult) {
    return true;
  }

  return false;
}
