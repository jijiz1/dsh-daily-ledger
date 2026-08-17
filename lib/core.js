const DAY_MS = 86_400_000;

export function emptyLedger() {
  return { schemaVersion: 1, checkIns: {}, usage: {} };
}

export function dateKey(timestamp = Date.now(), timeZone = "Asia/Shanghai") {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function assertDateKey(value, label = "date") {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`${label} must use YYYY-MM-DD`);
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`${label} is not a valid calendar date`);
  }
  return value;
}

export function shiftDate(value, days) {
  assertDateKey(value);
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function normalizeUsage(usage) {
  const integer = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  return {
    uncachedInputTokens: integer(usage?.inputTokens),
    cacheReadTokens: integer(usage?.cacheReadTokens),
    cacheWriteTokens: integer(usage?.cacheWriteTokens),
    outputTokens: integer(usage?.outputTokens),
    reasoningTokens: integer(usage?.reasoningTokens)
  };
}

function activeRate(entries, day) {
  const candidates = (Array.isArray(entries) ? entries : [entries])
    .filter((entry) => entry && typeof entry === "object")
    .filter((entry) => !entry.effectiveFrom || entry.effectiveFrom <= day)
    .filter((entry) => !entry.effectiveTo || day < entry.effectiveTo)
    .sort((a, b) => String(b.effectiveFrom ?? "").localeCompare(String(a.effectiveFrom ?? "")));
  return candidates[0] ?? null;
}

export function resolveRate(pricing, currency, provider, model, day) {
  const book = pricing?.currencies?.[currency];
  if (!book || !book.models) return null;
  const key = `${provider}/${model}`.toLowerCase();
  const direct = Object.entries(book.models)
    .find(([candidate]) => candidate.toLowerCase() === key)?.[1];
  const rate = activeRate(direct, day);
  if (!rate) return null;
  return {
    currency,
    symbol: String(book.symbol ?? currency),
    source: String(book.source ?? "custom pricing.json"),
    effectiveFrom: String(rate.effectiveFrom ?? "unknown"),
    ratesPerMillion: {
      uncachedInput: Number(rate.uncachedInput ?? 0),
      cacheRead: Number(rate.cacheRead ?? 0),
      cacheWrite: Number(rate.cacheWrite ?? rate.uncachedInput ?? 0),
      output: Number(rate.output ?? 0)
    }
  };
}

function roundMoney(value) {
  return Math.round((value + Number.EPSILON) * 1e12) / 1e12;
}

export function priceUsage(usage, rate) {
  if (!rate) return null;
  const perMillion = rate.ratesPerMillion;
  const parts = {
    uncachedInput: usage.uncachedInputTokens * perMillion.uncachedInput / 1_000_000,
    cacheRead: usage.cacheReadTokens * perMillion.cacheRead / 1_000_000,
    cacheWrite: usage.cacheWriteTokens * perMillion.cacheWrite / 1_000_000,
    output: usage.outputTokens * perMillion.output / 1_000_000
  };
  return {
    currency: rate.currency,
    symbol: rate.symbol,
    source: rate.source,
    effectiveFrom: rate.effectiveFrom,
    ratesPerMillion: { ...perMillion },
    parts: Object.fromEntries(Object.entries(parts).map(([key, value]) => [key, roundMoney(value)])),
    total: roundMoney(Object.values(parts).reduce((sum, value) => sum + value, 0))
  };
}

export function buildUsageRecord({ sampleId, timestamp, sessionId, turn, step, provider, model, usage, pricing, timeZone }) {
  const day = dateKey(timestamp, timeZone);
  const normalized = normalizeUsage(usage);
  const costs = {};
  for (const currency of Object.keys(pricing?.currencies ?? {})) {
    const rate = resolveRate(pricing, currency, provider, model, day);
    costs[currency] = priceUsage(normalized, rate);
  }
  return {
    id: sampleId,
    timestamp,
    date: day,
    sessionId,
    turn,
    step,
    provider,
    model,
    usage: normalized,
    costs
  };
}

function zeroTokens() {
  return {
    uncachedInputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0
  };
}

function addUsage(target, usage) {
  target.uncachedInputTokens += usage.uncachedInputTokens;
  target.cacheReadTokens += usage.cacheReadTokens;
  target.cacheWriteTokens += usage.cacheWriteTokens;
  target.outputTokens += usage.outputTokens;
  target.reasoningTokens += usage.reasoningTokens;
  target.totalTokens += usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
}

export function aggregateUsage(ledger, { startDate, endDate, currency }) {
  assertDateKey(startDate, "startDate");
  assertDateKey(endDate, "endDate");
  if (startDate > endDate) throw new Error("startDate must not be after endDate");
  const models = new Map();
  const days = new Map();
  const total = { ...zeroTokens(), requests: 0, pricedRequests: 0, cost: 0 };

  for (const record of Object.values(ledger.usage ?? {})) {
    if (!record || record.date < startDate || record.date > endDate) continue;
    const key = `${record.provider}/${record.model}`;
    if (!models.has(key)) models.set(key, { provider: record.provider, model: record.model, ...zeroTokens(), requests: 0, pricedRequests: 0, cost: 0 });
    if (!days.has(record.date)) days.set(record.date, { date: record.date, ...zeroTokens(), requests: 0, pricedRequests: 0, cost: 0 });
    const model = models.get(key);
    const day = days.get(record.date);
    for (const bucket of [total, model, day]) {
      addUsage(bucket, record.usage);
      bucket.requests += 1;
      const priced = record.costs?.[currency];
      if (priced) {
        bucket.pricedRequests += 1;
        bucket.cost = roundMoney(bucket.cost + priced.total);
      }
    }
  }

  const shape = (value) => ({
    ...value,
    cost: value.pricedRequests === value.requests ? value.cost : null,
    pricedCost: value.cost,
    unpricedRequests: value.requests - value.pricedRequests
  });
  return {
    startDate,
    endDate,
    currency,
    total: shape(total),
    models: [...models.values()].map(shape).sort((a, b) => b.totalTokens - a.totalTokens),
    days: [...days.values()].map(shape).sort((a, b) => a.date.localeCompare(b.date))
  };
}

export function checkInStats(ledger, today) {
  assertDateKey(today, "today");
  const dates = Object.keys(ledger.checkIns ?? {}).sort();
  if (dates.length === 0) return { checkedToday: false, totalDays: 0, currentStreak: 0, longestStreak: 0, lastDate: null };
  let longest = 1;
  let run = 1;
  for (let index = 1; index < dates.length; index += 1) {
    if (shiftDate(dates[index - 1], 1) === dates[index]) run += 1;
    else run = 1;
    longest = Math.max(longest, run);
  }
  const lastDate = dates.at(-1);
  let current = 0;
  if (lastDate === today || lastDate === shiftDate(today, -1)) {
    current = 1;
    for (let index = dates.length - 1; index > 0; index -= 1) {
      if (shiftDate(dates[index - 1], 1) !== dates[index]) break;
      current += 1;
    }
  }
  return {
    checkedToday: Boolean(ledger.checkIns?.[today]),
    totalDays: dates.length,
    currentStreak: current,
    longestStreak: longest,
    lastDate
  };
}

export function formatMoney(amount, currency, symbol) {
  if (amount === null || amount === undefined) return "价格未配置";
  const digits = amount === 0 ? 2 : amount < 0.0001 ? 8 : amount < 0.01 ? 6 : 4;
  return `${symbol}${amount.toFixed(digits)} ${currency}`;
}

export function renderReport(report, symbol) {
  const totalCost = report.total.cost === null
    ? `${formatMoney(report.total.pricedCost, report.currency, symbol)}（另有 ${report.total.unpricedRequests} 次调用未配置价格）`
    : formatMoney(report.total.cost, report.currency, symbol);
  const lines = [
    `统计区间：${report.startDate} 至 ${report.endDate}`,
    `总计：${report.total.totalTokens.toLocaleString("en-US")} tokens，${report.total.requests} 次模型调用，${totalCost}`,
    `  未缓存输入 ${report.total.uncachedInputTokens.toLocaleString("en-US")}｜缓存读取 ${report.total.cacheReadTokens.toLocaleString("en-US")}｜缓存写入 ${report.total.cacheWriteTokens.toLocaleString("en-US")}｜输出 ${report.total.outputTokens.toLocaleString("en-US")}｜其中推理 ${report.total.reasoningTokens.toLocaleString("en-US")}`
  ];
  if (report.models.length === 0) lines.push("暂无已记录的模型用量。插件只会自动记录安装启用后的新调用。");
  else {
    lines.push("按模型：");
    for (const model of report.models) {
      const cost = model.cost === null
        ? `${formatMoney(model.pricedCost, report.currency, symbol)} + ${model.unpricedRequests} 次未定价`
        : formatMoney(model.cost, report.currency, symbol);
      lines.push(`- ${model.provider}/${model.model}: ${model.totalTokens.toLocaleString("en-US")} tokens，${model.requests} 次，${cost}`);
      lines.push(`  输入 ${model.uncachedInputTokens.toLocaleString("en-US")}｜缓存读 ${model.cacheReadTokens.toLocaleString("en-US")}｜缓存写 ${model.cacheWriteTokens.toLocaleString("en-US")}｜输出 ${model.outputTokens.toLocaleString("en-US")}｜推理 ${model.reasoningTokens.toLocaleString("en-US")}`);
    }
  }
  return lines.join("\n");
}
