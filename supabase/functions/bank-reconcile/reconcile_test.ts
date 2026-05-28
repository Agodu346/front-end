import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  type BankCredit,
  classifyCredit,
  type DirectSale,
  parseAmount,
  parseSheetDate,
  reconcile,
  type Settlement,
} from "./reconcile.ts";

// Synthesized fixtures: shapes mirror the real workbook, customer names
// replaced to avoid committing third-party PII. Driver / POS-agent names
// match the live business identities since they're hardcoded
// classification anchors.

const settlements: Settlement[] = [
  {
    settlement_id: "FRI-S-20260502-2",
    date: "02-May-2026",
    driver: "Mr. Friday",
    amount_ngn: 140_000,
    type: "Cash via POS",
    payer_name: "CHUKWU FAVOUR OLUCHI",
    bank_txn_ref: "D50sbxr261240003",
    matched: true,
  },
  {
    settlement_id: "FRI-S-20260504-4",
    date: "04-May-2026",
    driver: "Mr. Friday",
    amount_ngn: 50_000,
    type: "Driver bank transfer",
    payer_name: "FRIDAY NWANCHO NWALI",
    bank_txn_ref: "",
    matched: false,
  },
  {
    settlement_id: "FRI-S-20260505-6",
    date: "05-May-2026",
    driver: "Mr. Friday",
    amount_ngn: 120_000,
    type: "Cash via POS",
    payer_name: "CHUKWU FAVOUR OLUCHI",
    bank_txn_ref: "",
    matched: false,
  },
];

const directSales: DirectSale[] = [
  {
    sale_id: "DS-20260507-5",
    date: "07-May-2026",
    customer: "WHOLESALE A",
    product: "Wholesale — TBC",
    total_ngn: 55_000,
    payment_method: "Transfer",
    transfer_ref: "",
    verified: false,
  },
];

Deno.test("parseAmount handles ₦, commas, parens, dash", () => {
  assertEquals(parseAmount("₦140,000"), 140_000);
  assertEquals(parseAmount("(₦5,000)"), -5_000);
  assertEquals(parseAmount("-"), 0);
  assertEquals(parseAmount(140_000), 140_000);
});

Deno.test("parseSheetDate handles dd-mmm-yyyy", () => {
  const d = parseSheetDate("02-May-2026");
  assertEquals(d.getUTCFullYear(), 2026);
  assertEquals(d.getUTCMonth(), 4);
  assertEquals(d.getUTCDate(), 2);
});

Deno.test("classifyCredit: DEBIT → expense", () => {
  const c: BankCredit = {
    txn_datetime: "04-May-2026",
    direction: "DEBIT",
    amount_ngn: 50_000,
    narration: "NIP TRANSFER IFO PAPERTUAL — for tyre",
    reference: "D50drye261240002",
  };
  assertEquals(classifyCredit(c), "expense");
});

Deno.test("classifyCredit: CEO patterns", () => {
  assertEquals(
    classifyCredit({
      txn_datetime: "10-May-2026",
      direction: "CREDIT",
      amount_ngn: 500_000,
      narration: "NIP FROM DR AGODU — CAPITAL INJECTION",
      reference: "X",
    }),
    "ceo_injection",
  );
});

Deno.test("classifyCredit: CHUKWU FAVOUR OLUCHI → pos_deposit", () => {
  assertEquals(
    classifyCredit({
      txn_datetime: "02-May-2026",
      direction: "CREDIT",
      amount_ngn: 140_000,
      narration: "NIP FROM CHUKWU FAVOUR OLUCHI / TRF FOR CUSTOMER",
      reference: "X",
    }),
    "pos_deposit",
  );
});

Deno.test("classifyCredit: FRIDAY NWANCHO NWALI → driver_transfer", () => {
  assertEquals(
    classifyCredit({
      txn_datetime: "04-May-2026",
      direction: "CREDIT",
      amount_ngn: 50_000,
      narration: "NIP FROM FRIDAY NWANCHO NWALI",
      reference: "X",
    }),
    "driver_transfer",
  );
});

Deno.test("exact reference match on Settlement → confidence 100", () => {
  const credit: BankCredit = {
    txn_datetime: "02-May-2026",
    direction: "CREDIT",
    amount_ngn: 140_000,
    narration: "NIP FROM CHUKWU FAVOUR OLUCHI / TRF FOR CUSTOMER",
    reference: "D50sbxr261240003",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.match_kind, "settlement_by_reference");
  assertEquals(r.matched_settlement_id, "FRI-S-20260502-2");
  assertEquals(r.proposed_match_status, "Matched");
  assertEquals(r.confidence, 100);
});

Deno.test("fallback: driver transfer with empty ref on Settlement side", () => {
  const credit: BankCredit = {
    txn_datetime: "04-May-2026",
    direction: "CREDIT",
    amount_ngn: 50_000,
    narration: "NIP FROM FRIDAY NWANCHO NWALI",
    reference: "D50bmam261240003",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.match_kind, "settlement_by_fallback");
  assertEquals(r.matched_settlement_id, "FRI-S-20260504-4");
  assertEquals(r.confidence, 90);
});

Deno.test("fallback: POS deposit restricted to Cash via POS type", () => {
  const credit: BankCredit = {
    txn_datetime: "05-May-2026",
    direction: "CREDIT",
    amount_ngn: 120_000,
    narration: "NIP FROM CHUKWU FAVOUR OLUCHI",
    reference: "D50klci261250003",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.match_kind, "settlement_by_fallback");
  assertEquals(r.matched_settlement_id, "FRI-S-20260505-6");
});

Deno.test("CEO injection never matched, status set correctly", () => {
  const credit: BankCredit = {
    txn_datetime: "10-May-2026",
    direction: "CREDIT",
    amount_ngn: 500_000,
    narration: "NIP FROM DR AGODU — CAPITAL INJECTION",
    reference: "D50ceox261300003",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.classification, "ceo_injection");
  assertEquals(r.proposed_match_status, "CEO injection");
  assertEquals(r.match_kind, "no_match");
});

Deno.test("DEBIT routed to Expense", () => {
  const credit: BankCredit = {
    txn_datetime: "04-May-2026",
    direction: "DEBIT",
    amount_ngn: 50_000,
    narration: "NIP TRANSFER IFO PAPERTUAL — for tyre",
    reference: "D50drye261240002",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.proposed_match_status, "Expense");
});

Deno.test("customer transfer with no matching sale → Investigate", () => {
  const credit: BankCredit = {
    txn_datetime: "04-May-2026",
    direction: "CREDIT",
    amount_ngn: 2_000,
    narration: "NIP FROM TEST CUSTOMER",
    reference: "D50TEST001",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.proposed_match_status, "Investigate");
  assertEquals(r.match_kind, "no_match");
});

Deno.test("customer transfer with matching Direct Sale on amount+date", () => {
  const credit: BankCredit = {
    txn_datetime: "07-May-2026",
    direction: "CREDIT",
    amount_ngn: 55_000,
    narration: "NIP FROM WHOLESALE CUSTOMER",
    reference: "D50TESTNEW",
  };
  const r = reconcile(credit, settlements, directSales);
  assertEquals(r.match_kind, "directsale_by_fallback");
  assertEquals(r.matched_sale_id, "DS-20260507-5");
  assertEquals(r.confidence, 85);
});
