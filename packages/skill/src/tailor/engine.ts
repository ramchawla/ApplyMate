import { runClaude, streamClaude, type ClaudeRunner, type StreamRunner } from "./claude-cli";
import { runCodex, streamCodex } from "./codex-cli";

// APPLYMATE_ENGINE=codex swaps Claude Code for the Codex CLI; read per call so
// tests and a restarted bridge pick it up without re-importing.
const codex = () => process.env.APPLYMATE_ENGINE === "codex";

export const runModel: ClaudeRunner = (opts) => (codex() ? runCodex : runClaude)(opts);
export const streamModel: StreamRunner = (opts) => (codex() ? streamCodex : streamClaude)(opts);
