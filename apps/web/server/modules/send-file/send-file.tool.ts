import { tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

import { SendFileError, shareFile } from './send-file.service.js';

/** The SDK tool for one turn; paths are resolved against the turn's working folder. */
export function createSendFileTool(cwd: string | null | undefined) {
  return tool(
    'send_file',
    'Send a file to the user. It shows in the chat as a card they can preview or download (phone and other computers too). Max 100 MB.',
    {
      path: z.string().describe('Absolute path, or relative to the working folder'),
      caption: z.string().optional().describe('One short line about the file'),
    },
    async (args) => {
      try {
        const shared = await shareFile(args, { cwd });
        return { content: [{ type: 'text', text: JSON.stringify(shared) }] };
      } catch (error) {
        const message = error instanceof SendFileError ? error.message : `Could not send the file: ${(error as Error)?.message || error}`;
        return { content: [{ type: 'text', text: message }], isError: true };
      }
    },
  );
}
