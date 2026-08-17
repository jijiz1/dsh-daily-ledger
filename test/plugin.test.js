import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "../index.js";

test("plugin registers tools, records usage, and performs an idempotent check-in", async () => {
  const home = mkdtempSync(join(tmpdir(), "dsh-daily-ledger-"));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const tools = new Map();
    let eventListener;
    const routes = new Map();
    const ctx = {
      tools: { register(definition) { tools.set(definition.name, definition); } },
      webServer: {
        port: 3080,
        register(route) {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        }
      },
      effect(factory) { return factory(); },
      on(name, listener) {
        assert.equal(name, "session/event");
        eventListener = listener;
      }
    };
    apply(ctx);
    assert.deepEqual([...routes.keys()].sort(), ["/daily-ledger/check-in", "/daily-ledger/state"]);
    assert.deepEqual([...tools.keys()].sort(), ["daily_check_in", "daily_ledger_status", "daily_token_cost_report"]);
    assert.deepEqual(tools.get("daily_check_in").parameters, {
      type: "object",
      additionalProperties: false,
      properties: { note: { type: "string", description: "Optional short note about today's work (maximum 500 characters)." } }
    });

    const session = { id: "smoke-session" };
    eventListener(session, {
      type: "request/header",
      time: Date.parse("2026-08-17T01:00:00Z"),
      data: { header: { config: { provider: "deepseek-official", model: "deepseek-v4-flash" } } }
    });
    eventListener(session, {
      type: "assistant/message",
      time: Date.parse("2026-08-17T01:01:00Z"),
      data: { turn: 1, step: 0, usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 50 } }
    });
    const report = await tools.get("daily_token_cost_report").execute({ date: "2026-08-17", currency: "CNY" });
    assert.equal(report.totalTokens, 1050);
    assert.equal(report.requests, 1);
    assert.equal(report.unpricedRequests, 0);
    assert.match(report.text, /deepseek-official\/deepseek-v4-flash/);

    const first = await tools.get("daily_check_in").execute({ note: "smoke" });
    const second = await tools.get("daily_check_in").execute({ note: "updated" });
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.ok(existsSync(join(home, "daily-ledger", "ledger.json")));
    const ledger = JSON.parse(readFileSync(join(home, "daily-ledger", "ledger.json"), "utf8"));
    assert.equal(Object.keys(ledger.usage).length, 1);
    assert.equal(Object.keys(ledger.checkIns).length, 1);
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});
