import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { chmodSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodex, streamCodex } from "../../packages/skill/src/tailor/codex-cli";
import { runModel } from "../../packages/skill/src/tailor/engine";

const FAKE = fileURLToPath(new URL("./fixtures/fake-codex.mjs", import.meta.url));

beforeAll(() => chmodSync(FAKE, 0o755));
afterEach(() => {
  for (const k of ["FAKE_CODEX_MODE", "OPENAI_API_KEY", "APPLYMATE_ENGINE", "APPLYMATE_CODEX_BIN", "APPLYMATE_MODEL"])
    delete process.env[k];
});

type Echo = { args: string[]; input: string; cwd: string; schema: unknown; apiKey: string | null };

describe("runCodex", () => {
  it("pipes the prompt, passes the schema file, isolates, and parses the final message", async () => {
    process.env.OPENAI_API_KEY = "sk-should-not-leak";
    const out = (await runCodex({
      bin: FAKE,
      system: 'SYS "quoted"\nline2',
      prompt: "hello",
      schema: { type: "object" },
    })) as Echo;
    expect(out.input).toBe("hello");
    expect(out.schema).toEqual({ type: "object" });
    expect(out.apiKey).toBeNull();
    expect(out.args.slice(0, 2)).toEqual(["exec", "--json"]);
    expect(out.args.at(-1)).toBe("-");
    for (const f of ["--ephemeral", "--skip-git-repo-check", "--ignore-user-config"])
      expect(out.args).toContain(f);
    expect(out.args[out.args.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(out.args[out.args.indexOf("--disable") + 1]).toBe("shell_tool");
    expect(out.args).toContain('approval_policy="never"');
    expect(out.args).toContain("project_doc_max_bytes=0");
    expect(out.args).toContain('model_reasoning_effort="low"');
    expect(out.args).toContain('developer_instructions="SYS \\"quoted\\"\\nline2"');
    expect(out.args).not.toContain("-m"); // Codex's own default model
    expect(out.cwd).toMatch(/applymate-codex-/);
    expect(existsSync(out.cwd)).toBe(false); // temp dir cleaned up
  });

  it("passes APPLYMATE_MODEL as -m", async () => {
    process.env.APPLYMATE_MODEL = "gpt-x";
    const out = (await runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {} })) as Echo;
    expect(out.args[out.args.indexOf("-m") + 1]).toBe("gpt-x");
  });

  it("tolerates a fenced JSON message", async () => {
    process.env.FAKE_CODEX_MODE = "fenced";
    expect(await runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {} })).toEqual({ a: 1 });
  });

  it("rejects with the turn.failed message", async () => {
    process.env.FAKE_CODEX_MODE = "turn-failed";
    await expect(runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {} })).rejects.toThrow(
      /usage limit reached/,
    );
  });

  it("rejects with stderr tail on non-zero exit", async () => {
    process.env.FAKE_CODEX_MODE = "fail";
    await expect(runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {} })).rejects.toThrow(
      /exit 1.*kaput/,
    );
  });

  it("fails closed when Codex starts a tool (e.g. a shell command)", async () => {
    process.env.FAKE_CODEX_MODE = "tool";
    await expect(runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {} })).rejects.toThrow(
      /tool \(command_execution\); refused/,
    );
  });

  it("rejects on timeout", async () => {
    process.env.FAKE_CODEX_MODE = "hang";
    await expect(
      runCodex({ bin: FAKE, system: "s", prompt: "p", schema: {}, timeoutMs: 300 }),
    ).rejects.toThrow(/timed out/);
  });

  it("rejects clearly when the binary is missing", async () => {
    await expect(
      runCodex({ bin: "/nonexistent/codex", system: "s", prompt: "p", schema: {} }),
    ).rejects.toThrow(/codex CLI not found/);
  });
});

describe("streamCodex", () => {
  it("emits each completed agent message and resolves them joined", async () => {
    process.env.FAKE_CODEX_MODE = "stream";
    const deltas: string[] = [];
    const text = await streamCodex({ bin: FAKE, system: "s", prompt: "p", onDelta: (t) => deltas.push(t) });
    expect(deltas).toEqual(["Hello", "\n\nWorld"]);
    expect(text).toBe(deltas.join(""));
  });

  it("sends no --output-schema", async () => {
    const text = await streamCodex({ bin: FAKE, system: "s", prompt: "p", onDelta: () => {} });
    expect((JSON.parse(text) as Echo).args).not.toContain("--output-schema");
  });

  it("rejects (no uncaught exception) when onDelta throws", async () => {
    process.env.FAKE_CODEX_MODE = "stream";
    await expect(
      streamCodex({
        bin: FAKE,
        system: "s",
        prompt: "p",
        onDelta: () => {
          throw new Error("cb exploded");
        },
      }),
    ).rejects.toThrow(/cb exploded/);
  });
});

describe("runModel", () => {
  it("routes to Codex when APPLYMATE_ENGINE=codex", async () => {
    process.env.APPLYMATE_ENGINE = "codex";
    process.env.APPLYMATE_CODEX_BIN = FAKE;
    const out = (await runModel({ system: "s", prompt: "via engine", schema: {} })) as Echo;
    expect(out.input).toBe("via engine");
  });
});
