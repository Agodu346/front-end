// Edge Function entry. Thin wrapper around reconcile().
// Until service-account Sheets read lands, settlements + directSales must
// be supplied in the POST body. n8n integration replaces that wiring.

import { reconcile } from "./reconcile.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return new Response(
      JSON.stringify({ error: "POST only" }),
      { status: 405, headers: { "content-type": "application/json" } },
    );
  }
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "Invalid JSON body" }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
  }
  const { credit, settlements, directSales } = body as {
    credit?: unknown;
    settlements?: unknown;
    directSales?: unknown;
  };
  if (!credit || !Array.isArray(settlements) || !Array.isArray(directSales)) {
    // TODO: once GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON + ORDERS_SHEET_ID land,
    // fetch settlements + directSales from the workbook here instead of
    // requiring them in the payload.
    return new Response(
      JSON.stringify({
        status: "not_implemented",
        message:
          "Sheets read not wired yet. POST { credit, settlements, directSales } to exercise the matcher directly.",
      }),
      { status: 501, headers: { "content-type": "application/json" } },
    );
  }
  // deno-lint-ignore no-explicit-any
  const result = reconcile(credit as any, settlements as any, directSales as any);
  return new Response(JSON.stringify(result, null, 2), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
});
