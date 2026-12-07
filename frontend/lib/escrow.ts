/**
 * USDC deals: the sponsor funds a ReadEscrow deal on Base Sepolia, then binds it to a ReadProof deal on GenLayer
 * (open_escrow_deal). GenLayer validators read the escrow on Base before they accept the binding; afterwards every
 * payment ReadProof decides is an order that a relayer carries to ReadEscrow.settle. The relayer can pay only the
 * orders' recipients, only up to the price, only once per order and only before refundAfter; after that the sponsor
 * takes back what is left.
 */

import { createPublicClient, createWalletClient, custom, http, keccak256, toHex, type Hex } from "viem";
import { baseSepolia } from "viem/chains";

export const BASE_CHAIN_ID = 84532;
export const BASESCAN = "https://sepolia.basescan.org";
export const READ_ESCROW = (process.env.NEXT_PUBLIC_READ_ESCROW || "0xd9ee1e081740c824f52552ce9c14e1be828d8f29") as Hex;
export const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as Hex;
export const RELAYER = (process.env.NEXT_PUBLIC_RELAYER || "0xD879c461273Bf091F15E315e5C8a9126Ce9CE174") as Hex;
export const USDC_FAUCET = "https://faucet.circle.com";
/** Days after the window's end that a USDC deal keeps its escrow: 14 for submissions, then survival, then 7 to confirm. */
export const GRACE_DAYS = 14;
export const SETTLE_DAYS = 7;

export const escrowAbi = [
  { type: "function", name: "openDeal", stateMutability: "nonpayable",
    inputs: [{ name: "salt", type: "bytes32" }, { name: "court", type: "address" }, { name: "relayer", type: "address" },
      { name: "terms", type: "bytes32" }, { name: "price", type: "uint128" }, { name: "slots", type: "uint32" }, { name: "refundAfter", type: "uint64" }],
    outputs: [{ name: "id", type: "bytes32" }] },
  { type: "function", name: "refund", stateMutability: "nonpayable", inputs: [{ name: "id", type: "bytes32" }], outputs: [] },
  { type: "function", name: "dealId", stateMutability: "view", inputs: [{ name: "sponsor", type: "address" }, { name: "salt", type: "bytes32" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "settled", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "deals", stateMutability: "view", inputs: [{ type: "bytes32" }],
    outputs: [{ name: "sponsor", type: "address" }, { name: "relayer", type: "address" }, { name: "court", type: "address" }, { name: "terms", type: "bytes32" },
      { name: "price", type: "uint128" }, { name: "slots", type: "uint32" }, { name: "orders", type: "uint32" }, { name: "refundAfter", type: "uint64" }, { name: "balance", type: "uint128" }] },
] as const;

const erc20Abi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ type: "address" }, { type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

export const base = createPublicClient({ chain: baseSepolia, transport: http("https://sepolia.base.org") });

export const formatUsdc = (v: bigint | number | string | undefined, digits = 2) =>
  (Number(BigInt(String(v ?? 0))) / 1e6).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 6 });

export function parseUsdc(input: string): bigint | null {
  const s = input.trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s)) return null;
  const [i, f = ""] = s.split(".");
  return BigInt(i) * 1_000_000n + BigInt((f + "000000").slice(0, 6));
}

export interface Terms {
  feed: string;
  appleId: string;
  brand: string;
  code: string;
  points: string;
  start: string;
  end: string;
  survivalDays: number;
}

/** What a ReadEscrow deal commits to: sha256 of the terms as compact JSON, exactly as ReadProof's terms_hash() computes them. */
export async function termsHash(t: Terms): Promise<Hex> {
  const pts = t.points.split(/[|\n]/).map((p) => p.trim()).filter(Boolean);
  const raw = JSON.stringify([t.feed.trim(), t.appleId.trim(), t.brand.trim(), t.code.trim(), pts, t.start.trim(), t.end.trim(), Number(t.survivalDays)]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return `0x${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
}

/** The earliest refund date ReadProof accepts for these terms (with a day to spare), as unix seconds. */
export function refundAfterFor(end: string, survivalDays: number): number {
  return Math.floor(Date.parse(`${end}T00:00:00Z`) / 1000) + (GRACE_DAYS + survivalDays + SETTLE_DAYS + 1) * 86_400;
}

export const usdcBalance = (owner: string) =>
  base.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [owner as Hex] }) as Promise<bigint>;

export async function escrowDeal(id: string) {
  const [sponsor, relayer, court, terms, price, slots, orders, refundAfter, balance] = (await base.readContract({
    address: READ_ESCROW, abi: escrowAbi, functionName: "deals", args: [id as Hex] })) as readonly [Hex, Hex, Hex, Hex, bigint, number, number, bigint, bigint];
  return { sponsor, relayer, court, terms, price, slots, orders, refundAfter: Number(refundAfter), balance };
}

export const escrowUrl = () => `${BASESCAN}/address/${READ_ESCROW}`;

export const isSettled = (escrowId: string, orderId: string) =>
  base.readContract({ address: READ_ESCROW, abi: escrowAbi, functionName: "settled", args: [escrowId as Hex, keccak256(toHex(orderId))] }) as Promise<boolean>;

function provider(): any {
  const eth = typeof window !== "undefined" ? (window as any).ethereum : null;
  if (!eth) throw new Error("A browser wallet is needed to fund the escrow on Base Sepolia.");
  return eth;
}

export async function switchToBase() {
  const eth = provider();
  const hex = `0x${BASE_CHAIN_ID.toString(16)}`;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (err: any) {
    if (err?.code !== 4902 && err?.data?.originalError?.code !== 4902) throw err;
    await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: hex, chainName: "Base Sepolia", rpcUrls: ["https://sepolia.base.org"],
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, blockExplorerUrls: [BASESCAN] }] });
  }
}

export type EscrowStep = "switch" | "approve" | "open" | "done";

/**
 * Fund a ReadEscrow deal from the connected wallet: switch it to Base Sepolia, approve USDC if needed, open the deal.
 * The salt is random, so every call opens a new deal. Returns the deal id and the Base transactions.
 */
export async function openEscrow(
  sponsor: string,
  { court, terms, price, slots, refundAfter }: { court: string; terms: Hex; price: bigint; slots: number; refundAfter: number },
  onStep?: (s: EscrowStep, tx?: string) => void
) {
  const budget = price * BigInt(slots);
  const have = await usdcBalance(sponsor);
  if (have < budget) throw new Error(`The escrow needs ${formatUsdc(budget)} USDC on Base Sepolia and this wallet holds ${formatUsdc(have)}. Get test USDC at ${USDC_FAUCET}.`);
  onStep?.("switch");
  await switchToBase();
  const wallet = createWalletClient({ chain: baseSepolia, transport: custom(provider()), account: sponsor as Hex });
  const allowance = (await base.readContract({ address: USDC, abi: erc20Abi, functionName: "allowance", args: [sponsor as Hex, READ_ESCROW] })) as bigint;
  let approveTx: string | undefined;
  if (allowance < budget) {
    onStep?.("approve");
    approveTx = await wallet.writeContract({ address: USDC, abi: erc20Abi, functionName: "approve", args: [READ_ESCROW, budget] });
    await base.waitForTransactionReceipt({ hash: approveTx as Hex });
  }
  const salt = keccak256(toHex(crypto.getRandomValues(new Uint8Array(32))));
  const id = (await base.readContract({ address: READ_ESCROW, abi: escrowAbi, functionName: "dealId", args: [sponsor as Hex, salt] })) as Hex;
  onStep?.("open");
  const openTx = await wallet.writeContract({ address: READ_ESCROW, abi: escrowAbi, functionName: "openDeal",
    args: [salt, court as Hex, RELAYER, terms, price, slots, BigInt(refundAfter)] });
  const receipt = await base.waitForTransactionReceipt({ hash: openTx });
  if (receipt.status !== "success") throw new Error(`ReadEscrow.openDeal reverted on Base Sepolia (${BASESCAN}/tx/${openTx}).`);
  onStep?.("done", openTx);
  return { id, approveTx, openTx };
}

/** Take back what is left in an escrow once its refund date has passed (anyone may call; it pays the sponsor). */
export async function refundEscrow(account: string, id: string) {
  await switchToBase();
  const wallet = createWalletClient({ chain: baseSepolia, transport: custom(provider()), account: account as Hex });
  const tx = await wallet.writeContract({ address: READ_ESCROW, abi: escrowAbi, functionName: "refund", args: [id as Hex] });
  await base.waitForTransactionReceipt({ hash: tx });
  return tx;
}
