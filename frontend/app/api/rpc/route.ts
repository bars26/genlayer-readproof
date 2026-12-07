import { NETWORKS } from "@/lib/network";

/**
 * Same-origin relay for Bradbury reads. The GenLayer node RPC that answers `gen_call` (rpc.bradbury.genlayer.com) answers
 * POST with CORS headers but refuses the browser's CORS preflight (OPTIONS → 405), so a browser cannot call it directly.
 * Only read methods are relayed; writes go from the wallet to the chain RPC as before.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const READS = new Set([
  "gen_call",
  "gen_getContractSchema",
  "gen_getContractCode",
  "eth_call",
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBalance",
  "net_version",
]);

export async function POST(request: Request) {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const calls = Array.isArray(body) ? body : [body];
  if (!calls.length || calls.length > 20 || calls.some((c) => !READS.has(String(c?.method)))) {
    return Response.json({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "Only read methods are relayed" } }, { status: 400 });
  }
  const upstream = await fetch(NETWORKS.bradbury.readRpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" },
  });
}
