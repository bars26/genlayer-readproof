import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { createClient as createBradburyClient } from "genlayer-js-bradbury";
import { testnetBradbury } from "genlayer-js-bradbury/chains";
import { createWalletClient, http, keccak256, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { NETWORKS, networkFrom } from "@/lib/network";
import { READ_ESCROW, base, escrowAbi } from "@/lib/escrow";

/**
 * The relayer: carries every USDC order ReadProof has made to ReadEscrow.settle on Base Sepolia.
 *
 * Anyone may trigger it (the app does after a confirm, a claim or a dispute; a schedule does too), because it can only
 * do what the orders say: ReadEscrow lets the relayer pay an order once, up to the deal's price and only before the
 * refund date, and the orders come from ReadProof itself, read from the network. The key is RELAYER_KEY (server only).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const last: Record<string, number> = {};
const MIN_GAP_MS = 15_000;

type Order = { id: string; escrow: string; to: string; amount: string | number; kind: string };

async function orders(network: "studio" | "bradbury"): Promise<Order[]> {
  const net = NETWORKS[network];
  const client: any =
    network === "bradbury"
      ? createBradburyClient({ chain: testnetBradbury, endpoint: net.readRpc } as any)
      : createClient({ chain: studionet, endpoint: net.readRpc } as any);
  const out: Order[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = (await client.readContract({ address: net.contract, functionName: "get_orders", args: [offset, 200] })) as any[];
    out.push(...page.map((o) => (o instanceof Map ? Object.fromEntries(o) : o)));
    if (page.length < 200) return out;
  }
}

export async function POST(request: Request) {
  const key = process.env.RELAYER_KEY;
  if (!key) return Response.json({ error: "The relayer is not configured here." }, { status: 503 });
  const network = networkFrom(new URL(request.url).searchParams.get("network"));
  if (!/^0x[0-9a-fA-F]{40}$/.test(NETWORKS[network].contract)) return Response.json({ error: "No contract on this network." }, { status: 400 });
  if (Date.now() - (last[network] ?? 0) < MIN_GAP_MS) return Response.json({ skipped: "ran moments ago" });
  last[network] = Date.now();

  const account = privateKeyToAccount(key as Hex);
  const wallet = createWalletClient({ chain: baseSepolia, transport: http("https://sepolia.base.org"), account });
  const done: { order: string; tx?: string; error?: string }[] = [];
  for (const o of await orders(network)) {
    const key = keccak256(toHex(o.id));
    if (await base.readContract({ address: READ_ESCROW, abi: escrowAbi, functionName: "settled", args: [o.escrow as Hex, key] })) continue;
    try {
      const amount = BigInt(String(o.amount));
      const settleAbi = [{ type: "function", name: "settle", stateMutability: "nonpayable",
        inputs: [{ type: "bytes32" }, { type: "string" }, { type: "address" }, { type: "uint256" }], outputs: [] }] as const;
      const tx = await wallet.writeContract({ address: READ_ESCROW, abi: settleAbi, functionName: "settle", args: [o.escrow as Hex, o.id, o.to as Hex, amount] });
      await base.waitForTransactionReceipt({ hash: tx });
      done.push({ order: o.id, tx });
    } catch (err: any) {
      done.push({ order: o.id, error: (err?.shortMessage || String(err)).slice(0, 200) });
    }
  }
  return Response.json({ network, relayer: account.address, done });
}
