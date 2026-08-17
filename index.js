import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  aggregateUsage,
  assertDateKey,
  buildUsageRecord,
  checkInStats,
  dateKey,
  renderReport,
  shiftDate
} from "./lib/core.js";
import { LedgerStore } from "./lib/store.js";

export const name = "daily-ledger";
export const inject = ["tools", "webServer"];

const packageDir = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TIME_ZONE = "Asia/Shanghai";
const DEFAULT_CURRENCY = "CNY";

// Local bundles resolve through their real checkout path, so importing a host
// package as a peer would make `dsh plugin ... add /absolute/path` fragile.
// A ToolDefinition is a public structural contract; this tiny adapter converts
// our convenient property specs into the strict JSON Schemas the registry owns.
function objectJsonSchema(properties) {
  const required = [];
  const normalized = {};
  for (const [key, property] of Object.entries(properties)) {
    if (property.required === true) required.push(key);
    const { required: _required, ...schema } = property;
    normalized[key] = schema;
  }
  return {
    type: "object",
    additionalProperties: false,
    properties: normalized,
    ...(required.length > 0 ? { required } : {})
  };
}

function defineLocalTool(options) {
  return {
    name: options.name,
    description: options.description,
    parameters: objectJsonSchema(options.parameters),
    output: {
      schema: objectJsonSchema(options.output.schema.properties),
      render: options.output.render
    },
    execute: options.execute,
    ...(options.presentCall ? { presentCall: options.presentCall } : {})
  };
}

function resolveHome() {
  return process.env.DSH_HOME || join(homedir(), ".dsh");
}

function textOutputSchema(extra = {}) {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      text: { type: "string", required: true },
      ...extra
    }
  };
}

function currencySymbol(pricing, currency) {
  return String(pricing?.currencies?.[currency]?.symbol ?? currency);
}

function reportRange(args, today) {
  if (args.date !== undefined && args.days !== undefined) throw new Error("use either date or days, not both");
  if (args.date !== undefined) {
    const date = assertDateKey(args.date);
    return { startDate: date, endDate: date };
  }
  const days = args.days ?? 1;
  if (!Number.isSafeInteger(days) || days < 1 || days > 366) throw new Error("days must be an integer from 1 to 366");
  return { startDate: shiftDate(today, -(days - 1)), endDate: today };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'"
  });
  res.end(payload);
}

function readJsonBody(req, limit = 16_384) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("request body is too large"), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > limit) return;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text.length === 0 ? {} : JSON.parse(text));
      } catch {
        reject(Object.assign(new Error("request body must be valid JSON"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function assertLocalRequest(req, port) {
  const host = String(req.headers.host ?? "").toLowerCase();
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);
  if (!allowedHosts.has(host)) throw Object.assign(new Error("untrusted host"), { status: 403 });
  const origin = req.headers.origin;
  if (origin) {
    let originHost;
    try { originHost = new URL(origin).host.toLowerCase(); } catch { originHost = ""; }
    if (originHost !== host) throw Object.assign(new Error("cross-origin request rejected"), { status: 403 });
  }
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") {
    throw Object.assign(new Error("cross-site request rejected"), { status: 403 });
  }
}

function registerJsonRoute(ctx, path, handler) {
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path,
    async handler(req, res) {
      try {
        assertLocalRequest(req, ctx.webServer.port);
        if (req.method !== "POST") {
          res.setHeader("allow", "POST");
          sendJson(res, 405, { error: "method not allowed" });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await handler(body));
      } catch (error) {
        const status = Number.isInteger(error?.status) ? error.status : 400;
        sendJson(res, status, { error: error instanceof Error ? error.message : String(error) });
      }
    }
  }), `daily-ledger: ${path}`);
}

export function apply(ctx) {
  const timeZone = process.env.DSH_DAILY_LEDGER_TIME_ZONE || DEFAULT_TIME_ZONE;
  // Validate at activation so a typo fails loudly rather than shifting billing dates.
  dateKey(Date.now(), timeZone);
  const store = new LedgerStore({
    dataDir: join(resolveHome(), "daily-ledger"),
    defaultPricingPath: join(packageDir, "pricing.default.json")
  });
  const routes = new Map();

  registerJsonRoute(ctx, "/daily-ledger/state", (body) => {
    store.reloadPricing();
    const currency = body.currency ?? DEFAULT_CURRENCY;
    if (!store.pricing?.currencies?.[currency]) throw new Error(`currency ${currency} is not configured in pricing.json`);
    const today = dateKey(Date.now(), timeZone);
    const range = reportRange({ days: body.days ?? 7 }, today);
    const report = aggregateUsage(store.ledger, { ...range, currency });
    return {
      today,
      timeZone,
      currency,
      symbol: currencySymbol(store.pricing, currency),
      pricingUpdatedAt: String(store.pricing.updatedAt ?? "unknown"),
      checkIn: checkInStats(store.ledger, today),
      todayEntry: store.ledger.checkIns?.[today] ?? null,
      report
    };
  });

  registerJsonRoute(ctx, "/daily-ledger/check-in", (body) => {
    const note = String(body.note ?? "").trim();
    if (note.length > 500) throw new Error("note must be 500 characters or fewer");
    const now = Date.now();
    const today = dateKey(now, timeZone);
    const result = store.checkIn(today, now, note);
    return {
      date: today,
      duplicate: result.duplicate,
      entry: result.entry,
      checkIn: checkInStats(store.ledger, today)
    };
  });

  ctx.on("session/event", (session, event) => {
    if (event.type === "request/header") {
      routes.set(String(session.id), {
        provider: event.data.header.config.provider,
        model: event.data.header.config.model
      });
      return;
    }
    if (event.type === "request/context") {
      routes.set(String(session.id), {
        provider: event.data.provider,
        model: event.data.model
      });
      return;
    }

    let turn;
    let step;
    let usage;
    if (event.type === "assistant/chunk" && event.data.chunk.type === "usage") {
      ({ turn, step } = event.data);
      usage = event.data.chunk.usage;
    } else if (event.type === "assistant/message" && event.data.usage !== undefined) {
      ({ turn, step, usage } = event.data);
    } else return;

    const sessionId = String(session.id);
    const route = routes.get(sessionId) ?? { provider: "unknown", model: "unknown" };
    const sampleId = `${sessionId}:${turn}:${step}`;
    const record = buildUsageRecord({
      sampleId,
      timestamp: event.time,
      sessionId,
      turn,
      step,
      provider: route.provider,
      model: route.model,
      usage,
      pricing: store.pricing,
      timeZone
    });
    store.upsertUsage(record);
  });

  ctx.tools.register(defineLocalTool({
    name: "daily_check_in",
    description: "Record today's personal daily check-in in the DSH ledger. Use when the user asks to 打卡/check in. Calling it again on the same day updates the note without increasing the day count.",
    parameters: {
      note: {
        type: "string",
        description: "Optional short note about today's work (maximum 500 characters)."
      }
    },
    output: {
      schema: textOutputSchema({
        date: { type: "string", required: true },
        duplicate: { type: "boolean", required: true },
        currentStreak: { type: "integer", required: true },
        longestStreak: { type: "integer", required: true },
        totalDays: { type: "integer", required: true }
      }),
      render: (_args, value) => [{ type: "text", text: value.text }]
    },
    execute(args) {
      const note = String(args.note ?? "").trim();
      if (note.length > 500) throw new Error("note must be 500 characters or fewer");
      const now = Date.now();
      const today = dateKey(now, timeZone);
      const result = store.checkIn(today, now, note);
      const stats = checkInStats(store.ledger, today);
      const text = result.duplicate
        ? `今日（${today}）已打卡，本次已更新备注。连续 ${stats.currentStreak} 天，累计 ${stats.totalDays} 天，最长连续 ${stats.longestStreak} 天。`
        : `打卡成功：${today}。连续 ${stats.currentStreak} 天，累计 ${stats.totalDays} 天，最长连续 ${stats.longestStreak} 天。`;
      return Promise.resolve({ text, date: today, duplicate: result.duplicate, currentStreak: stats.currentStreak, longestStreak: stats.longestStreak, totalDays: stats.totalDays });
    },
    presentCall: () => ({ card: "generic", title: "每日打卡", kind: "other" })
  }));

  ctx.tools.register(defineLocalTool({
    name: "daily_token_cost_report",
    description: "Report durable DSH token usage and estimated billed amount, grouped by day and by provider/model. Use whenever the user asks about tokens, cost, spending, daily/monthly usage, or model breakdown. Unknown model prices are reported as unpriced, never as zero.",
    parameters: {
      date: { type: "string", description: "One calendar date in YYYY-MM-DD. Mutually exclusive with days." },
      days: { type: "integer", description: "Rolling number of days ending today, 1-366. Defaults to 1. Mutually exclusive with date." },
      currency: { type: "string", enum: ["CNY", "USD"], description: "Billing price book. Defaults to CNY." }
    },
    output: {
      schema: textOutputSchema({
        currency: { type: "string", required: true },
        startDate: { type: "string", required: true },
        endDate: { type: "string", required: true },
        totalTokens: { type: "integer", required: true },
        requests: { type: "integer", required: true },
        unpricedRequests: { type: "integer", required: true }
      }),
      render: (_args, value) => [{ type: "text", text: value.text }]
    },
    execute(args) {
      store.reloadPricing();
      const currency = args.currency ?? DEFAULT_CURRENCY;
      if (!store.pricing?.currencies?.[currency]) throw new Error(`currency ${currency} is not configured in pricing.json`);
      const today = dateKey(Date.now(), timeZone);
      const range = reportRange(args, today);
      const report = aggregateUsage(store.ledger, { ...range, currency });
      const text = renderReport(report, currencySymbol(store.pricing, currency));
      return Promise.resolve({ text, currency, startDate: report.startDate, endDate: report.endDate, totalTokens: report.total.totalTokens, requests: report.total.requests, unpricedRequests: report.total.unpricedRequests });
    },
    presentCall: () => ({ card: "generic", title: "Token 与金额统计", kind: "other" })
  }));

  ctx.tools.register(defineLocalTool({
    name: "daily_ledger_status",
    description: "Quickly show whether today's check-in is complete, the current streak, and today's token/cost summary.",
    parameters: {},
    output: {
      schema: textOutputSchema({
        checkedToday: { type: "boolean", required: true },
        currentStreak: { type: "integer", required: true },
        totalTokens: { type: "integer", required: true }
      }),
      render: (_args, value) => [{ type: "text", text: value.text }]
    },
    execute() {
      const today = dateKey(Date.now(), timeZone);
      const stats = checkInStats(store.ledger, today);
      const report = aggregateUsage(store.ledger, { startDate: today, endDate: today, currency: DEFAULT_CURRENCY });
      const symbol = currencySymbol(store.pricing, DEFAULT_CURRENCY);
      const cost = report.total.cost === null
        ? `${symbol}${report.total.pricedCost} + ${report.total.unpricedRequests} 次未定价`
        : `${symbol}${report.total.cost}`;
      const text = `${stats.checkedToday ? "今日已打卡" : "今日未打卡"}；当前连续 ${stats.currentStreak} 天。今日 ${report.total.totalTokens.toLocaleString("en-US")} tokens，${report.total.requests} 次模型调用，估算 ${cost} ${DEFAULT_CURRENCY}。`;
      return Promise.resolve({ text, checkedToday: stats.checkedToday, currentStreak: stats.currentStreak, totalTokens: report.total.totalTokens });
    },
    presentCall: () => ({ card: "generic", title: "今日账本状态", kind: "other" })
  }));
}
