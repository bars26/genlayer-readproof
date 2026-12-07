// Shared helpers for ReadEscrow on Base Sepolia (chain 84532): clients, USDC, the terms hash ReadProof checks,
// opening and funding a deal, settling an order, refunding.
//
// Test keys live outside the repo, in ~/.config/genlayer-demos/:
//   shortleash-keys.json  ops: the Studio demo sponsor (holds the test ETH and USDC), also funds the others
//   readproof-v2-keys.json  relayer: carries ReadProof's orders to ReadEscrow; show: the demo show's wallet
//   fieldcall-bradbury-sponsor.json  the Bradbury demo sponsor (same key on Bradbury and Base)

import fs from "node:fs";
import crypto from "node:crypto";
import { createPublicClient, createWalletClient, erc20Abi, http, keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";

export const BASE_RPC = "https://sepolia.base.org";
export const BASESCAN = "https://sepolia.basescan.org";
export const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // Circle's USDC on Base Sepolia
const transport = http(BASE_RPC);
export const base = createPublicClient({ chain: baseSepolia, transport });
export const wallet = (key) => createWalletClient({ chain: baseSepolia, transport, account: privateKeyToAccount(key) });

const HOME = `${process.env.HOME}/.config/genlayer-demos`;
const json = (f) => JSON.parse(fs.readFileSync(`${HOME}/${f}`, "utf8"));
export const keys = {
  ops: () => json("shortleash-keys.json").ops.key,
  relayer: () => json("readproof-v2-keys.json").relayer.key,
  show: () => json("readproof-v2-keys.json").show.key,
  bradburySponsor: () => json("fieldcall-bradbury-sponsor.json").privateKey,
};

export const artifact = JSON.parse(fs.readFileSync(new URL("../evm/out/ReadEscrow.sol/ReadEscrow.json", import.meta.url), "utf8"));
export const abi = artifact.abi;
const deploymentsFile = new URL("../deployments.json", import.meta.url);
export const deployments = () => (fs.existsSync(deploymentsFile) ? JSON.parse(fs.readFileSync(deploymentsFile, "utf8")) : {});
export function saveDeployment(patch) {
  fs.writeFileSync(deploymentsFile, JSON.stringify({ ...deployments(), ...patch }, null, 2) + "\n");
}

/** The terms a ReadEscrow deal commits to, exactly as ReadProof's terms_hash() computes them. */
export function termsHash({ feed, appleId, brand, code, points, start, end, survivalDays }) {
  const pts = String(points).split(/[|\n]/).map((p) => p.trim()).filter(Boolean);
  const raw = JSON.stringify([feed.trim(), appleId.trim(), brand.trim(), code.trim(), pts, start.trim(), end.trim(), Number(survivalDays)]);
  return "0x" + crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

export async function usdcOf(address) {
  return base.readContract({ address: USDC, abi: erc20Abi, functionName: "balanceOf", args: [address] });
}

async function sent(hash) {
  const rc = await base.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`reverted: ${hash}`);
  return rc;
}

export async function record(escrow, id) {
  const [sponsor, relayer, court, terms, price, slots, orders, refundAfter, balance] = await base.readContract({
    address: escrow, abi, functionName: "deals", args: [id] });
  return { sponsor, relayer, court, terms, price, slots: Number(slots), orders: Number(orders), refundAfter: Number(refundAfter), balance };
}

/** Approve and open a fully funded deal. Returns { id, approveTx, openTx }. */
export async function openDeal(key, escrow, { salt, court, relayer, terms, price, slots, refundAfter }) {
  const w = wallet(key);
  const budget = BigInt(price) * BigInt(slots);
  const approveTx = await w.writeContract({ address: USDC, abi: erc20Abi, functionName: "approve", args: [escrow, budget] });
  await sent(approveTx);
  const s = keccak256(toHex(salt));
  const id = await base.readContract({ address: escrow, abi, functionName: "dealId", args: [w.account.address, s] });
  const openTx = await w.writeContract({ address: escrow, abi, functionName: "openDeal",
    args: [s, court, relayer, terms, BigInt(price), slots, BigInt(refundAfter)] });
  await sent(openTx);
  return { id, approveTx, openTx };
}

export async function isSettled(escrow, id, order) {
  return base.readContract({ address: escrow, abi, functionName: "settled", args: [id, keccak256(toHex(order))] });
}

export async function settle(key, escrow, id, order, to, amount) {
  const hash = await wallet(key).writeContract({ address: escrow, abi, functionName: "settle", args: [id, order, to, BigInt(amount)] });
  await sent(hash);
  return hash;
}

export async function refund(key, escrow, id) {
  const hash = await wallet(key).writeContract({ address: escrow, abi, functionName: "refund", args: [id] });
  await sent(hash);
  return hash;
}

export async function transfer(key, to, { eth = 0n, usdc = 0n }) {
  const w = wallet(key);
  const out = {};
  if (eth) out.eth = await sent(await w.sendTransaction({ to, value: eth })).then((r) => r.transactionHash);
  if (usdc) out.usdc = await sent(await w.writeContract({ address: USDC, abi: erc20Abi, functionName: "transfer", args: [to, usdc] })).then((r) => r.transactionHash);
  return out;
}
