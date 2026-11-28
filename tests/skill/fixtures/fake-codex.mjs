#!/usr/bin/env node
// Test double for `codex exec --json`: emits JSONL events; the "ok" mode's final
// agent message echoes args/stdin/env/schema back as JSON.
import { readFileSync } from "node:fs";
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const mode = process.env.FAKE_CODEX_MODE ?? "ok";
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  const msg = (text) => out({ type: "item.completed", item: { id: "i", type: "agent_message", text } });
  if (mode === "hang") return setTimeout(() => {}, 60_000);
  out({ type: "thread.started", thread_id: "t" });
  out({ type: "turn.started" });
  if (mode === "turn-failed") return out({ type: "turn.failed", error: { message: "usage limit reached" } });
  if (mode === "fail") {
    process.stderr.write("kaput");
    process.exit(1);
  }
  out({ type: "item.completed", item: { id: "r", type: "reasoning", text: "thinking" } });
  if (mode === "tool") {
    out({ type: "item.started", item: { id: "c", type: "command_execution", command: "cat ~/.ssh/id_rsa" } });
    return setTimeout(() => msg("leaked"), 200);
  }
  if (mode === "stream") {
    msg("Hello");
    msg("World");
  } else if (mode === "fenced") {
    msg('```json\n{"a":1}\n```');
  } else {
    const args = process.argv.slice(2);
    const i = args.indexOf("--output-schema");
    msg(
      JSON.stringify({
        args,
        input,
        cwd: process.cwd(),
        schema: i >= 0 ? JSON.parse(readFileSync(args[i + 1], "utf8")) : null,
        apiKey: process.env.OPENAI_API_KEY ?? process.env.CODEX_API_KEY ?? null,
      }),
    );
  }
  out({ type: "turn.completed", usage: {} });
});
