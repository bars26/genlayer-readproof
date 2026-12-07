// The refund path of ReadEscrow on Base Sepolia, in two runs an hour apart.
//
//   node scripts/refund-demo.mjs   # 1st run: open a small deal that refunds in 61 minutes; refund now is refused
//   node scripts/refund-demo.mjs   # 2nd run, after that time: the relayer can no longer settle; the sponsor gets it all back
//
// No GenLayer deal binds this escrow, as when a sponsor funds a deal and never opens it on GenLayer, or when a show
// never delivers: the money goes back to the sponsor once refundAfter has passed, and only then. Writes docs/v2-refund.json.

import { existsSync, readFileSync, writeFileSync } from "fs";
import { keccak256, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { BASESCAN, base, deployments, keys, openDeal, record, refund, usdcOf, abi } from "./base.mjs";

const OUT = new URL("../docs/v2-refund.json", import.meta.url);
const run = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8")) : { steps: [] };
const save = () => writeFileSync(OUT, JSON.stringify(run, null, 2));
const { readEscrow: ESCROW, studio: COURT } = deployments();
const sponsor = privateKeyToAccount(keys.ops()).address;
const relayer = privateKeyToAccount(keys.relayer()).address;
const PRICE = 250_000n;

/** The revert reason a call would hit, or null if it would go through. */
async function refusal(account, functionName, args) {
  try {
    await base.simulateContract({ address: ESCROW, abi, functionName, args, account });
    return null;
  } catch (e) {
    return e.walk?.((x) => x.reason)?.reason ?? (e.shortMessage || e.message).split("\n")[0];
  }
}

if (!run.deal) {
  const refundAfter = Math.floor(Date.now() / 1000) + 61 * 60;
  const terms = keccak256(toHex("refund demo: no GenLayer deal binds this escrow"));
  const r = await openDeal(keys.ops(), ESCROW, { salt: `refund-demo:${refundAfter}`, court: COURT, relayer, terms,
    price: PRICE, slots: 1, refundAfter });
  run.deal = { ...r, refundAfter: new Date(refundAfter * 1000).toISOString(), price: PRICE.toString() };
  console.log(`opened ${r.id}, refunds after ${run.deal.refundAfter}: ${BASESCAN}/tx/${r.openTx}`);
  const early = await refusal(sponsor, "refund", [r.id]);
  run.steps.push({ name: "refund before refundAfter", at: new Date().toISOString(), refused: early });
  console.log("refund now ->", early);
  save();
  if (!early) throw new Error("an early refund was not refused");
  process.exit(0);
}

const id = run.deal.id;
if (Date.now() < Date.parse(run.deal.refundAfter)) {
  console.log(`too early: run again after ${run.deal.refundAfter}`);
  process.exit(0);
}
if (!run.steps.find((s) => s.name === "refund")) {
  const late = await refusal(relayer, "settle", [id, "order_late", relayer, PRICE]);
  run.steps.push({ name: "settle after refundAfter", at: new Date().toISOString(), refused: late });
  console.log("relayer settles after the date ->", late);
  if (!late) throw new Error("a late settle was not refused");
  const before = await usdcOf(sponsor);
  const tx = await refund(keys.ops(), ESCROW, id);
  const after = await usdcOf(sponsor);
  const d = await record(ESCROW, id);
  run.steps.push({ name: "refund", at: new Date().toISOString(), tx, returned: (after - before).toString(), balance_left: d.balance.toString() });
  console.log(`refunded ${Number(after - before) / 1e6} USDC to the sponsor: ${BASESCAN}/tx/${tx}; deal balance now ${d.balance}`);
  const again = await refusal(sponsor, "refund", [id]);
  run.steps.push({ name: "refund twice", at: new Date().toISOString(), refused: again });
  console.log("refund again ->", again);
  save();
  if (after - before !== PRICE || d.balance !== 0n || !again) throw new Error("refund books do not match");
}
console.log("refund demo done");
