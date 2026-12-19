import { strict as assert } from "assert";
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from "axios";
import { after, before, beforeEach, describe, it } from "node:test";

import { initializeTokenProvider } from "../src/auth/index.js";
import { registerAccountTools } from "../src/tools/accounts.js";
import { registerVoucherTools } from "../src/tools/vouchers.js";

type Handler = (params: Record<string, unknown>) => Promise<any>;

// Capture tool handlers without starting a real MCP server
const handlers = new Map<string, Handler>();
const fakeServer = {
  registerTool: (name: string, _config: unknown, handler: Handler) => {
    handlers.set(name, handler);
  }
} as any;
registerAccountTools(fakeServer);
registerVoucherTools(fakeServer);
const getAccount = handlers.get("fortnox_get_account")!;
const getVoucher = handlers.get("fortnox_get_voucher")!;

// Stub HTTP: every request is answered by `respond`, nothing reaches Fortnox
let requests: InternalAxiosRequestConfig[] = [];
let respond: (config: InternalAxiosRequestConfig) => unknown;
const originalAdapter = axios.defaults.adapter;
const stubAdapter: AxiosAdapter = async (config) => {
  requests.push(config);
  return { status: 200, statusText: "", headers: {}, config, data: respond(config) };
};

before(() => {
  initializeTokenProvider({
    getAccessToken: async () => "test-token",
    isAuthenticated: () => true,
    getTokenInfo: () => null
  });
  axios.defaults.adapter = stubAdapter;
});

after(() => {
  axios.defaults.adapter = originalAdapter;
});

beforeEach(() => {
  requests = [];
});

describe("fortnox_get_account", () => {
  const account = {
    Number: 2893,
    Description: "Skulder till närstående personer",
    Active: true,
    BalanceBroughtForward: 0,
    BalanceCarriedForward: 2572.33,
    Year: 8
  };

  it("asks Fortnox for the given financial year", async () => {
    respond = () => ({ Account: account });

    const result = await getAccount({ account_number: 2893, financial_year: 8, response_format: "json" });

    assert.equal(requests.length, 1);
    assert.match(requests[0].url!, /\/3\/accounts\/2893$/);
    assert.equal(requests[0].params?.financialyear, 8);
    assert.equal(result.structuredContent.year, 8);
    assert.equal(result.structuredContent.balance_brought_forward, 0);
    assert.equal(result.structuredContent.balance_carried_forward, 2572.33);
  });

  it("sends no year when none is given", async () => {
    respond = () => ({ Account: account });

    await getAccount({ account_number: 2893, response_format: "json" });

    assert.equal(requests[0].params?.financialyear, undefined);
  });
});

describe("fortnox_get_voucher", () => {
  // A81 2026: changed with "Ändra" in Fortnox, so the old rows are struck
  const voucher = {
    VoucherSeries: "A",
    VoucherNumber: 81,
    Year: 8,
    Description: "Amazon",
    TransactionDate: "2026-08-12",
    VoucherRows: [
      { Account: 1930, Debit: 0, Credit: 749.54, Removed: true },
      { Account: 6110, Debit: 749.54, Credit: 0, Removed: true },
      { Account: 1930, Debit: 0, Credit: 749.5, Removed: false },
      { Account: 6110, Debit: 749.5, Credit: 0, Removed: false }
    ]
  };

  it("keeps struck rows in json, flagged", async () => {
    respond = () => ({ Voucher: voucher });

    const result = await getVoucher({ voucher_series: "A", voucher_number: 81, financial_year: 8, response_format: "json" });

    assert.equal(result.structuredContent.removed_rows, 2);
    assert.deepEqual(
      result.structuredContent.rows.map((r: any) => [r.removed, r.account_number, r.debit, r.credit]),
      [[true, 1930, 0, 749.54], [true, 6110, 749.54, 0], [false, 1930, 0, 749.5], [false, 6110, 749.5, 0]]
    );
  });

  it("marks struck rows in markdown and leaves them out of the totals", async () => {
    respond = () => ({ Voucher: voucher });

    const result = await getVoucher({ voucher_series: "A", voucher_number: 81, financial_year: 8, response_format: "markdown" });
    const text: string = result.content[0].text;
    const struckLines = text.split("\n").filter((l) => l.includes("STRUCK |"));
    const totalLine = text.split("\n").find((l) => l.startsWith("| **Total**"))!;

    assert.equal(struckLines.length, 2);
    assert.match(totalLine, /749,50/);
    assert.doesNotMatch(totalLine, /1.?499/);
    assert.match(text, /2 row\(s\) marked STRUCK/);
  });

  it("flags nothing when no row is struck", async () => {
    respond = () => ({ Voucher: { ...voucher, VoucherRows: voucher.VoucherRows.slice(2) } });

    const result = await getVoucher({ voucher_series: "A", voucher_number: 81, response_format: "json" });

    assert.equal(result.structuredContent.removed_rows, 0);
    assert.ok(result.structuredContent.rows.every((r: any) => r.removed === false));
  });
});
