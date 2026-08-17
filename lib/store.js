import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emptyLedger } from "./core.js";

function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`daily ledger could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function atomicWriteJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(temporary, path);
}

export class LedgerStore {
  constructor({ dataDir, defaultPricingPath }) {
    this.dataDir = dataDir;
    this.ledgerPath = join(dataDir, "ledger.json");
    this.pricingPath = join(dataDir, "pricing.json");
    mkdirSync(dataDir, { recursive: true });
    if (!existsSync(this.pricingPath)) {
      writeFileSync(this.pricingPath, readFileSync(defaultPricingPath, "utf8"), "utf8");
    }
    this.ledger = readJson(this.ledgerPath, emptyLedger());
    this.pricing = readJson(this.pricingPath, {});
  }

  reloadPricing() {
    this.pricing = readJson(this.pricingPath, {});
    return this.pricing;
  }

  save() {
    atomicWriteJson(this.ledgerPath, this.ledger);
  }

  upsertUsage(record) {
    this.ledger.usage[record.id] = record;
    this.save();
  }

  checkIn(date, timestamp, note) {
    const previous = this.ledger.checkIns[date];
    this.ledger.checkIns[date] = {
      at: previous?.at ?? timestamp,
      updatedAt: timestamp,
      note
    };
    this.save();
    return { duplicate: Boolean(previous), entry: this.ledger.checkIns[date] };
  }
}
