// zone-setup: retired (Oct 16). It created Victoria's sign-in account once and now does nothing.
Deno.serve(() => new Response(JSON.stringify({ error: "retired" }), { status: 410, headers: { "Content-Type": "application/json" } }));
