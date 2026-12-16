# Tool views

How a tool call and its result are drawn in the chat transcript.

The server normalizes each AI's tool events onto one set of tool names (Claude's:
`Bash`, `Read`, `Edit`, `TodoWrite`, …), so the same views serve every AI. What
each tool looks like is declared in one registry, `configs/toolConfigs.ts`, and
`ToolRenderer.tsx` reads it.

## Files

```
tools/
├── ToolRenderer.tsx            # the single entry point: picks the view for a tool call or result
├── configs/
│   ├── toolConfigs.ts          # TOOL_CONFIGS, the ToolDisplayConfig type, getToolConfig, shouldHideToolResult
│   └── permissionPanelRegistry.ts  # tools that answer a permission request with their own panel
├── OneLineDisplay.tsx          # one compact row (Read, Grep, WebSearch, …)
├── CollapsibleDisplay.tsx      # a row that opens to show content (Edit, Write, TodoWrite, unknown tools)
├── CollapsibleSection.tsx      # the <details>/<summary> wrapper under CollapsibleDisplay
├── BashCommandDisplay.tsx      # a command row that opens to show its output
├── BashEditDiff.tsx            # files a Bash command changed, listed under its row
├── PlanDisplay.tsx             # a proposed plan with its approve / revise decision
├── ToolDiffViewer.tsx          # the file diff
├── ToolErrorDisplay.tsx        # a failed tool result, folded by default
├── ToolStatusBadge.tsx         # pending / running / error / denied
├── DiffStatsBadge.tsx          # "+12 -3" on an edit
├── SubagentPanel.tsx           # a subagent's card, with its timeline read when opened
├── SubagentTimeline.tsx
├── WorkflowPanel.tsx           # a multi-agent run and its agents
├── Queue.tsx                   # the checklist rows used by TodoList
├── askAnswers.ts               # the picked answers of a live AskUserQuestion call
├── ContentRenderers/           # what goes inside a CollapsibleDisplay
│   ├── MarkdownContent.tsx
│   ├── FileListContent.tsx
│   ├── TodoListContent.tsx     # with TodoList.tsx: the one checklist view
│   ├── TaskListContent.tsx
│   ├── QuestionAnswerContent.tsx
│   └── TextContent.tsx         # plain text, JSON, code
├── InteractiveRenderers/
│   └── AskUserQuestionPanel.tsx    # the inline panel for answering the AI's questions
├── naru/                       # cards for naru's own tools
│   ├── SharedFileCard.tsx      # a file the AI sent, with SharedFilePreview.tsx
│   └── BrowserLoginCard.tsx    # a login handed to the user
└── index.ts                    # what the rest of the chat module imports
```

## How a tool call is drawn

`MessageComponent` (in `../transcript/`) renders `ToolRenderer` twice for a tool
call: once with `mode="input"` for the call and once with `mode="result"` for its
result. A failed result goes to `ToolErrorDisplay` instead.

`ToolRenderer` then:

1. Looks up `getToolConfig(toolName)`; a tool without an entry gets `Default`,
   which shows a one-line summary of its input and opens to the raw parameters.
2. Hands naru's own tools (send a file, browser login, run another AI, memory,
   spoken answer) to their cards.
3. Draws `Bash` as a command row with its output folded inside.
4. Otherwise follows the config's `type`: `one-line`, `collapsible`, `plan` or
   `hidden`. For a collapsible view, `contentType` picks the content renderer:
   `diff`, `markdown`, `file-list`, `todo-list`, `task`, `question-answer`,
   `text`, and for results also `success-message`.

`shouldHideToolResult` decides whether a result is shown at all: a config can
hide it always (`result.hidden`) or only when the call succeeded
(`result.hideOnSuccess`). An error is never hidden.

Namespaced MCP tool ids (`mcp__<server>__<tool>`) are shown in a readable form by
`formatToolDisplayName`; lookups keep the real name.

## Adding a tool

1. Add an entry to `TOOL_CONFIGS` in `configs/toolConfigs.ts`:

   ```typescript
   MyTool: {
     input: {
       type: 'one-line',                       // or 'collapsible'
       label: 'MyTool',
       getValue: (input) => input.some_field,  // the text on the row
       action: 'open-file',                    // 'copy' | 'open-file' | 'jump-to-results' | 'none'
     },
     result: {
       hideOnSuccess: true,                    // show the result only when it failed
     },
   },
   ```

   The `ToolDisplayConfig` type at the top of that file lists every field.
2. If the tool should have its own accent colour, add it to `getToolCategory` in
   `ToolRenderer.tsx`.
3. If the tool needs the user to answer inside a permission request, register a
   panel with `registerPermissionPanel` (see `AskUserQuestionPanel`).

A tool's own name can stay as it is. Any other text a user reads should come from
the translation files (`src/modules/i18n/locales/{en,ko}`), the way the
`SendMessage` entry reads its label with `i18n.t(...)`.

## Tests

The tests for these views are in `src/modules/chat/tests/` and `naru/tests/`, and
run with `npm run test:client`.
