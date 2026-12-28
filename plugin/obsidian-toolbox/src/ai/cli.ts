import { callCodex, cancelCodex, findCodex, listCodexModels, reviseChunkWithCodex, testCodex, withCodexSession } from "./codex";
import { callClaudeCode, cancelClaudeCode, findClaudeCode, listClaudeCodeModels, reviseChunkWithClaudeCode, testClaudeCode, withClaudeCodeSession } from "./claude-code";

export const cli = {
	codex: { call: callCodex, session: withCodexSession, revise: reviseChunkWithCodex, find: findCodex, models: listCodexModels, test: testCodex, cancel: cancelCodex },
	"claude-code": { call: callClaudeCode, session: withClaudeCodeSession, revise: reviseChunkWithClaudeCode, find: findClaudeCode, models: listClaudeCodeModels, test: testClaudeCode, cancel: cancelClaudeCode },
};
