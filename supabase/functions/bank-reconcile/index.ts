// Scaffold only. Hard-stop in effect: before any matching logic is added,
// service-account credentials must be provisioned, the Orders sheet headers
// and 5 sample rows must be read, and a column mapping must be confirmed by
// the owner. Only then does the matching ladder ship.

Deno.serve(() =>
  new Response(
    JSON.stringify({
      status: "not_implemented",
      message:
        "bank-reconcile scaffold. Awaiting Sheet column-mapping confirmation before matching logic ships.",
    }),
    { status: 501, headers: { "content-type": "application/json" } },
  )
);
