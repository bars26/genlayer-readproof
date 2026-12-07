// ReadProof v2 live run on Bradbury testnet (Phase 3) + Base Sepolia: the paid path, on five Bradbury validators.
// Resumable: finished steps are kept in docs/bradbury/v2-run.json and skipped on the next run.
//
//   node scripts/demo-bradbury-v2.mjs
//
// The sponsor (fieldcall-bradbury-sponsor, the same key on Bradbury and Base) funds a ReadEscrow deal with test USDC
// for the ReadProof demo show, a test feed in this repository that declares the show's wallet; a refused binding,
// a delivered and a refused episode, the confirmation that makes an order, and the relayer paying it on Base.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { privateKeyToAccount } from "viem/accounts";
import { EXPLORER, accountFrom, clientFor, keyFile, read as readOnce, write } from "./bradbury.mjs";
import { BASESCAN, deployments, isSettled, keys, openDeal, record, settle, termsHash, usdcOf } from "./base.mjs";

const dep = deployments();
const CONTRACT = process.env.CONTRACT ?? dep.bradbury;
const ESCROW = dep.readEscrow;
const sponsor = accountFrom(keyFile("fieldcall-bradbury-sponsor.json"));
const C = clientFor(sponsor);
const RELAYER = privateKeyToAccount(keys.relayer()).address;
const SHOW = privateKeyToAccount(keys.show()).address;
const FEED = "https://raw.githubusercontent.com/bars26/genlayer-readproof/v2-escrow/docs/demo-feed/feed.xml";
const PRICE = 250_000n;

mkdirSync(new URL("../docs/bradbury/", import.meta.url), { recursive: true });
const OUT = new URL("../docs/bradbury/v2-run.json", import.meta.url);
const run = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8"))
  : { network: "bradbury", contract: CONTRACT, escrow: ESCROW, accounts: { sponsor: sponsor.address, relayer: RELAYER, show: SHOW }, steps: [] };
if (run.contract !== CONTRACT) throw new Error(`docs/bradbury/v2-run.json is for ${run.contract}`);
const save = () => writeFileSync(OUT, JSON.stringify(run, null, 2));
const plain = (o) => JSON.parse(JSON.stringify(o instanceof Map ? Object.fromEntries(o) : o,
  (k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v)));

/** Bradbury's read RPC sometimes fails a gen_call ("failed to get fee inputs"): try again. */
async function read(address, fn, args) {
  for (let i = 0; ; i++) {
    try {
      return await readOnce(address, fn, args);
    } catch (e) {
      if (i >= 5) throw e;
      console.log(`  (read ${fn} failed: ${e.details ?? e.message}; retrying)`);
      await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
    }
  }
}

let txs = [];
async function step(name, fn) {
  const done = run.steps.find((s) => s.name === name);
  if (done) return console.log(`skip ${name}`), done.note;
  console.log(`\n== ${name}`);
  txs = [];
  const note = await fn();
  run.steps.push({ name, at: new Date().toISOString(), note: note ?? null, txs });
  save();
  if (note) console.log("  ->", JSON.stringify(note).slice(0, 300));
  return note;
}

/** A write on Bradbury; `refused` expects the contract to reject it (Bradbury reports no message, only the result). */
async function call(functionName, args, { refused = false } = {}) {
  const r = await write(C, CONTRACT, functionName, args);
  const exec = r.execution === "FINISHED_WITH_RETURN" ? "SUCCESS" : r.execution === "FINISHED_WITH_ERROR" ? "ERROR" : r.execution;
  txs.push({ who: "sponsor", call: `${functionName}(${args.map((a) => JSON.stringify(String(a)).slice(0, 60)).join(", ")})`, status: r.status, exec, hash: r.hash, votes: r.votes.join("/"), seconds: r.seconds });
  console.log(`  ${functionName} ${r.status} ${exec} ${r.votes.join("/")} ${r.seconds}s ${EXPLORER}/tx/${r.hash}`);
  if (refused ? exec !== "ERROR" : exec !== "SUCCESS") throw new Error(`${functionName}: expected ${refused ? "a refusal" : "success"}, got ${r.status}/${exec}`);
  return r;
}
const count = async (fn) => (await read(CONTRACT, fn, [0, 200])).length;

console.log("contract", CONTRACT, "escrow", ESCROW, "sponsor", sponsor.address);
const TERMS = { feed: FEED, appleId: "", brand: "Lumen Notes", code: "LUMEN20", points: "notes that sync offline | end-to-end encrypted",
  start: "2026-12-01", end: "2026-12-14", survivalDays: 1 };
const args = (t) => [t.feed, t.appleId, t.brand, t.code, t.points, t.start, t.end, t.survivalDays];

const escrow = await step("Base: the sponsor funds ReadEscrow for the demo show (0.25 USDC x 2)", async () => {
  const terms = termsHash(TERMS);
  const r = await openDeal(keys.bradburySponsor(), ESCROW, { salt: `${CONTRACT}:demo show`, court: CONTRACT, relayer: RELAYER, terms,
    price: PRICE, slots: 2, refundAfter: Math.floor(Date.parse("2027-01-06T00:00:00Z") / 1000) });
  console.log(`  escrow deal ${r.id} ${BASESCAN}/tx/${r.openTx}`);
  return { ...r, terms };
});

await step("refused: other terms than the escrow committed to (no promo code)", async () => {
  await call("open_escrow_deal", [...args({ ...TERMS, code: "" }), escrow.id], { refused: true });
  return { refused: "the escrow commits to other terms", deals: await count("get_deals") };
});

const deal = await step("open: the demo show, paid in USDC from the escrow", async () => {
  await call("open_escrow_deal", [...args(TERMS), escrow.id]);
  const d = plain((await read(CONTRACT, "get_deals", [0, 200])).map(plain).find((x) => x.escrow === escrow.id));
  return { id: d.id, escrow: d.escrow, price: d.price, slots: d.slots, refund_after: d.refund_after, show: d.show };
});

async function deliver(label, guid) {
  return step(`deliver: ${label}`, async () => {
    const id = `read_${await count("get_reads")}`;
    await call("deliver", [deal.id, guid]);
    const r = plain(await read(CONTRACT, "get_read", [id]));
    return { id, verdict: r.verdict, code: r.code, state: r.state, price: r.price, why: r.why };
  });
}
const e1 = await deliver("episode 1 (a full read)", "readproof-demo-ep1");
await deliver("episode 2 (a talking point missing)", "readproof-demo-ep2");

await step(`confirm: ${e1.id} (the feed declares the show's wallet)`, async () => {
  await call("confirm", [e1.id]);
  const r = plain(await read(CONTRACT, "get_read", [e1.id]));
  return { id: e1.id, state: r.state, host_wallet: r.host_wallet, orders: (await read(CONTRACT, "get_orders", [0, 200])).map(plain) };
});

await step("relay: the relayer carries every order to ReadEscrow", async () => {
  const done = [];
  for (const o of (await read(CONTRACT, "get_orders", [0, 200])).map(plain)) {
    if (await isSettled(ESCROW, o.escrow, o.id)) continue;
    const before = await usdcOf(o.to);
    const tx = await settle(keys.relayer(), ESCROW, o.escrow, o.id, o.to, o.amount);
    const after = await usdcOf(o.to);
    console.log(`  relayed ${o.id}: ${Number(o.amount) / 1e6} USDC to ${o.to} ${BASESCAN}/tx/${tx}`);
    done.push({ order: o.id, kind: o.kind, to: o.to, amount: o.amount, tx, received: (after - before).toString() });
  }
  return done;
});

await step("books after the relay", async () => {
  const d = plain(await read(CONTRACT, "get_deal", [deal.id]));
  const orders = (await read(CONTRACT, "get_orders", [0, 200])).map(plain).filter((o) => o.deal_id === deal.id);
  const e = await record(ESCROW, escrow.id);
  let paid = 0n, settled = 0;
  for (const o of orders) if (await isSettled(ESCROW, escrow.id, o.id)) { paid += BigInt(o.amount); settled++; }
  const ok = e.balance === e.price * BigInt(e.slots) - paid && e.orders === settled;
  const row = { label: "after the relay", deal: deal.id, escrow: escrow.id, base_balance: e.balance.toString(), orders: orders.length, settled, paid_total: d.paid_total, ok };
  console.log(`  books ${deal.id}: Base holds ${Number(e.balance) / 1e6} USDC = ${Number(e.price * BigInt(e.slots)) / 1e6} - ${Number(paid) / 1e6} settled; ${orders.length} orders, ${settled} settled ${ok ? "OK" : "MISMATCH"}`);
  if (!ok) throw new Error("books do not match");
  return [row];
});
console.log(`\nwrote docs/bradbury/v2-run.json`);
