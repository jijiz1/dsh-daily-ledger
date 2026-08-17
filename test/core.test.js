import test from "node:test";
import assert from "node:assert/strict";
import {
  aggregateUsage,
  buildUsageRecord,
  checkInStats,
  dateKey,
  emptyLedger,
  priceUsage,
  resolveRate
} from "../lib/core.js";
import pricing from "../pricing.default.json" with { type: "json" };

test("dateKey respects Asia/Shanghai day boundaries", () => {
  assert.equal(dateKey(Date.parse("2026-08-16T16:30:00Z"), "Asia/Shanghai"), "2026-08-17");
});

test("DeepSeek Flash pricing keeps token buckets disjoint", () => {
  const rate = resolveRate(pricing, "CNY", "deepseek-official", "deepseek-v4-flash", "2026-08-17");
  const cost = priceUsage({
    uncachedInputTokens: 1_000_000,
    cacheReadTokens: 1_000_000,
    cacheWriteTokens: 0,
    outputTokens: 1_000_000,
    reasoningTokens: 500_000
  }, rate);
  assert.equal(cost.total, 3.02);
  assert.equal(cost.parts.output, 2);
});

test("usage upserts aggregate by provider/model and flag unknown prices", () => {
  const ledger = emptyLedger();
  const base = {
    timestamp: Date.parse("2026-08-17T02:00:00Z"),
    sessionId: "s1",
    turn: 0,
    step: 0,
    pricing,
    timeZone: "Asia/Shanghai"
  };
  ledger.usage.a = buildUsageRecord({ ...base, sampleId: "a", provider: "deepseek-official", model: "deepseek-v4-flash", usage: { inputTokens: 100, cacheReadTokens: 900, outputTokens: 50 } });
  ledger.usage.b = buildUsageRecord({ ...base, sampleId: "b", step: 1, provider: "custom", model: "private-model", usage: { inputTokens: 10, outputTokens: 5 } });
  const report = aggregateUsage(ledger, { startDate: "2026-08-17", endDate: "2026-08-17", currency: "CNY" });
  assert.equal(report.total.totalTokens, 1065);
  assert.equal(report.total.requests, 2);
  assert.equal(report.total.unpricedRequests, 1);
  assert.equal(report.total.cost, null);
  assert.equal(report.models.length, 2);
});

test("check-in streaks are idempotent and calendar based", () => {
  const ledger = emptyLedger();
  for (const date of ["2026-08-13", "2026-08-14", "2026-08-16", "2026-08-17"]) ledger.checkIns[date] = { at: 0, updatedAt: 0, note: "" };
  const stats = checkInStats(ledger, "2026-08-17");
  assert.deepEqual(stats, { checkedToday: true, totalDays: 4, currentStreak: 2, longestStreak: 2, lastDate: "2026-08-17" });
});
