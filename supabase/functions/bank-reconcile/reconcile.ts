// Bank credit ↔ Settlement / Direct Sale matcher.
//
// Pure logic. Sheets I/O is not here — wire it in index.ts once
// service-account credentials land. The matcher takes inputs as arguments
// so it stays trivially testable.

export type Direction = "CREDIT" | "DEBIT";

export interface BankCredit {
  txn_datetime: string;          // ISO 8601 or dd-mmm-yyyy
  direction: Direction;
  amount_ngn: number | string;
  narration: string;
  reference: string;
  payer_name?: string;
}

export interface Settlement {
  settlement_id: string;
  date: string;                   // dd-mmm-yyyy
  driver: string;
  amount_ngn: number | string;
  type: "Cash via POS" | "Driver bank transfer" | "Driver-paid expense" | "Cheque" | "Other";
  payer_name: string;
  bank_txn_ref: string;
  matched: boolean;
}

export interface DirectSale {
  sale_id: string;
  date: string;
  customer: string;
  product: string;
  total_ngn: number | string;
  payment_method: "Cash" | "Transfer" | "POS" | string;
  transfer_ref: string;
  verified: boolean;
}

export type Classification =
  | "ceo_injection"
  | "pos_deposit"
  | "driver_transfer"
  | "customer_transfer"
  | "expense"
  | "unknown";

export type MatchKind =
  | "settlement_by_reference"
  | "settlement_by_fallback"
  | "directsale_by_reference"
  | "directsale_by_fallback"
  | "no_match";

export type MatchStatus = "Matched" | "CEO injection" | "Expense" | "Investigate";

export interface MatchResult {
  classification: Classification;
  match_kind: MatchKind;
  confidence: number;
  reason: string;
  matched_settlement_id?: string;
  matched_sale_id?: string;
  proposed_match_status: MatchStatus;
}

const POS_AGENT_NAME = "CHUKWU FAVOUR OLUCHI";
const CEO_PATTERNS = [/dr\.?\s*agodu/i, /dr\.?\s*agodi/i, /\bceo\b/i];

// v1 hardcoded driver bank names → canonical driver. v2 reads from Drivers tab.
const DRIVER_BANK_NAMES: Record<string, string> = {
  "FRIDAY NWANCHO NWALI": "Mr. Friday",
};

export function parseAmount(input: string | number): number {
  if (typeof input === "number") return input;
  const s = input.replace(/[₦\s,]/g, "");
  if (s === "-" || s === "") return 0;
  if (s.startsWith("(") && s.endsWith(")")) return -Number(s.slice(1, -1));
  return Number(s);
}

export function parseSheetDate(input: string): Date {
  const m = input.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (m) {
    const months: Record<string, number> = {
      Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
      Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
    };
    return new Date(Date.UTC(+m[3], months[m[2]], +m[1]));
  }
  return new Date(input);
}

function daysBetween(a: Date, b: Date): number {
  return Math.abs((a.getTime() - b.getTime()) / 86_400_000);
}

export function classifyCredit(credit: BankCredit): Classification {
  if (credit.direction === "DEBIT") return "expense";
  const text = `${credit.narration ?? ""} ${credit.payer_name ?? ""}`;
  if (CEO_PATTERNS.some((re) => re.test(text))) return "ceo_injection";
  if (text.includes(POS_AGENT_NAME)) return "pos_deposit";
  for (const bankName of Object.keys(DRIVER_BANK_NAMES)) {
    if (text.includes(bankName)) return "driver_transfer";
  }
  return "customer_transfer";
}

const WINDOW_DAYS = 3;

export function reconcile(
  credit: BankCredit,
  settlements: Settlement[],
  directSales: DirectSale[],
): MatchResult {
  const classification = classifyCredit(credit);

  if (classification === "ceo_injection") {
    return {
      classification,
      match_kind: "no_match",
      confidence: 100,
      reason: "CEO injection — never matched.",
      proposed_match_status: "CEO injection",
    };
  }
  if (classification === "expense") {
    return {
      classification,
      match_kind: "no_match",
      confidence: 100,
      reason: "Outgoing payment (DEBIT) — out of scope.",
      proposed_match_status: "Expense",
    };
  }

  const amount = parseAmount(credit.amount_ngn);
  const ref = credit.reference?.trim();
  const creditDate = parseSheetDate(credit.txn_datetime);

  if (ref) {
    const s = settlements.find((row) => row.bank_txn_ref?.trim() === ref);
    if (s) {
      return {
        classification,
        match_kind: "settlement_by_reference",
        confidence: 100,
        reason: `Exact reference match on Settlement ${s.settlement_id}.`,
        matched_settlement_id: s.settlement_id,
        proposed_match_status: "Matched",
      };
    }
    const ds = directSales.find((row) => row.transfer_ref?.trim() === ref);
    if (ds) {
      return {
        classification,
        match_kind: "directsale_by_reference",
        confidence: 100,
        reason: `Exact reference match on Direct Sale ${ds.sale_id}.`,
        matched_sale_id: ds.sale_id,
        proposed_match_status: "Matched",
      };
    }
  }

  if (classification === "pos_deposit" || classification === "driver_transfer") {
    const wantedType = classification === "pos_deposit" ? "Cash via POS" : "Driver bank transfer";
    const candidates = settlements.filter((s) =>
      !s.matched &&
      s.type === wantedType &&
      parseAmount(s.amount_ngn) === amount &&
      daysBetween(parseSheetDate(s.date), creditDate) <= WINDOW_DAYS
    );
    if (candidates.length === 1) {
      return {
        classification,
        match_kind: "settlement_by_fallback",
        confidence: 90,
        reason: `Single Settlement match on amount + ±${WINDOW_DAYS}d + Type=${wantedType}.`,
        matched_settlement_id: candidates[0].settlement_id,
        proposed_match_status: "Matched",
      };
    }
    return {
      classification,
      match_kind: "no_match",
      confidence: candidates.length === 0 ? 40 : 50,
      reason: candidates.length === 0
        ? `No unmatched Settlement of Type=${wantedType} at this amount within ±${WINDOW_DAYS}d.`
        : `${candidates.length} ambiguous Settlement candidates — human review.`,
      proposed_match_status: "Investigate",
    };
  }

  const dsCandidates = directSales.filter((ds) =>
    !ds.verified &&
    ds.payment_method === "Transfer" &&
    parseAmount(ds.total_ngn) === amount &&
    daysBetween(parseSheetDate(ds.date), creditDate) <= WINDOW_DAYS
  );
  if (dsCandidates.length === 1) {
    return {
      classification,
      match_kind: "directsale_by_fallback",
      confidence: 85,
      reason: `Single Direct Sale match on amount + ±${WINDOW_DAYS}d.`,
      matched_sale_id: dsCandidates[0].sale_id,
      proposed_match_status: "Matched",
    };
  }
  return {
    classification: "unknown",
    match_kind: "no_match",
    confidence: 30,
    reason: dsCandidates.length === 0
      ? "Customer transfer with no matching Direct Sale."
      : `${dsCandidates.length} ambiguous Direct Sale candidates — human review.`,
    proposed_match_status: "Investigate",
  };
}
