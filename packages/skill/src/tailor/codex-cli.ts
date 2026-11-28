import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeRunner, StreamRunner } from "./claude-cli";

interface CodexOptions {
  system: string;
  prompt: string;
  model?: string;
  effort?: string;
  timeoutMs?: number;
  bin?: string;
  schema?: object;
  onMessage?: (text: string) => void;
}

// Headless Codex CLI on the user's ChatGPT login — never an API key, so
// OPENAI_API_KEY / CODEX_API_KEY are stripped from the child env. Isolation
// mirrors runClaude: an empty temp cwd (no AGENTS.md to find), no project docs,
// no user config.toml (so no MCP servers), read-only sandbox, no approvals,
// nothing persisted. Unlike Claude's `--tools ""`, Codex has no documented
// "no tools" switch and read-only still allows reads, so the shell tool is
// disabled AND any tool item (command, file change, MCP, web search) fails the
// run closed: a job description could otherwise get a local file read and
// echoed into a cover letter. Resolves the completed agent messages in order.
function execCodex(opts: CodexOptions): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const cwd = mkdtempSync(join(tmpdir(), "applymate-codex-"));
    const args = [
      "exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config",
      "--sandbox", "read-only",
      "--disable", "shell_tool",
      "-c", 'approval_policy="never"',
      "-c", "project_doc_max_bytes=0",
      "-c", `model_reasoning_effort=${JSON.stringify(opts.effort ?? process.env.APPLYMATE_EFFORT ?? "low")}`,
      // A JSON string is a valid TOML basic string, so quotes/newlines survive -c parsing.
      "-c", `developer_instructions=${JSON.stringify(opts.system)}`,
    ];
    // No default model: Codex picks its own; "sonnet" etc. would be rejected.
    const model = opts.model ?? process.env.APPLYMATE_MODEL;
    if (model) args.push("-m", model);
    if (opts.schema) {
      const file = join(cwd, "schema.json");
      writeFileSync(file, JSON.stringify(opts.schema));
      args.push("--output-schema", file);
    }
    args.push("-");

    const env = { ...process.env };
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    const child = spawn(opts.bin ?? process.env.APPLYMATE_CODEX_BIN ?? "codex", args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdin.on("error", () => {}); // EPIPE when the binary is missing/dies early
    child.stdout.setEncoding("utf8");

    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rmSync(cwd, { recursive: true, force: true });
      fn();
    };
    const timeoutMs = opts.timeoutMs ?? 180_000;
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      finish(() => reject(new Error(`codex timed out after ${Math.round(timeoutMs / 1000)}s`)));
    }, timeoutMs);
    child.on("error", (err: NodeJS.ErrnoException) =>
      finish(() =>
        reject(
          err.code === "ENOENT"
            ? new Error("codex CLI not found on PATH — install Codex and run `codex login`")
            : err,
        ),
      ),
    );

    const messages: string[] = [];
    let failure: string | undefined;
    let stderr = "";
    let buf = "";
    // ponytail: Codex only reports completed agent messages (no text deltas), so
    // chat shows each message whole; switch to deltas if `--json` gains them.
    const onLine = (line: string) => {
      let ev: {
        type?: string;
        message?: string;
        error?: { message?: string };
        item?: { type?: string; text?: string };
      };
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      const kind = ev.item?.type;
      if (ev.type?.startsWith("item.") && kind && kind !== "agent_message" && kind !== "reasoning") {
        child.kill("SIGTERM");
        finish(() => reject(new Error(`codex tried to use a tool (${kind}); refused`)));
        return;
      }
      if (ev.type === "item.completed" && ev.item?.type === "agent_message" && ev.item.text) {
        messages.push(ev.item.text);
        if (settled || !opts.onMessage) return;
        try {
          opts.onMessage((messages.length > 1 ? "\n\n" : "") + ev.item.text);
        } catch (err) {
          child.kill("SIGTERM");
          finish(() => reject(err instanceof Error ? err : new Error(String(err))));
        }
      } else if (ev.type === "turn.failed" || ev.type === "error") {
        failure = `codex error: ${ev.error?.message ?? ev.message ?? "unknown"}`;
      }
    };
    child.stdout.on("data", (d) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        onLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      if (buf.trim()) onLine(buf);
      finish(() => {
        if (failure) return reject(new Error(failure));
        const detail = stderr.trim() ? `: ${stderr.trim().slice(-400)}` : "";
        if (code) return reject(new Error(`codex failed (exit ${code})${detail}`));
        if (!messages.length) return reject(new Error(`codex returned no text${detail}`));
        resolve(messages);
      });
    });
    child.stdin.end(opts.prompt);
  });
}

export const runCodex: ClaudeRunner = async (opts) => {
  const messages = await execCodex(opts);
  // --output-schema makes the final message the JSON; tolerate a code fence.
  const body = messages[messages.length - 1].trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("codex result was not valid JSON");
  }
};

export const streamCodex: StreamRunner = (opts) =>
  execCodex({ ...opts, onMessage: opts.onDelta }).then((m) => m.join("\n\n"));
