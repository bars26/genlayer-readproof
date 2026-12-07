// ReadProof v2 live run on GenLayer Studio + Base Sepolia: deals paid in USDC through ReadEscrow.
// Resumable: finished steps are kept in docs/v2-run.json and skipped on the next run.
//
//   node scripts/demo-v2.mjs                      # the real show (Podnews Daily): binding, reads, dispute, confirmations
//   DEMO_FEED=<url> node scripts/demo-v2.mjs      # + the demo show, whose feed declares a wallet: an order, relayed to Base
//
// Demo deals funded with test USDC on Base Sepolia and test GEN; the podcasts' episodes and transcripts are read live.
// Podnews Daily is real and has made no deal with anyone here; the "ReadProof demo show" feed is ours, made for this run.

import { existsSync, readFileSync, writeFileSync } from "fs";
import { createAccount } from "genlayer-js";
import { privateKeyToAccount } from "viem/accounts";
import { GEN, client, field, fund, log, read, reconcile, reconciliations, setContract, sleep, write } from "./studio.mjs";
import { deployments, isSettled, keys, openDeal, record, settle, termsHash, usdcOf, BASESCAN } from "./base.mjs";

const dep = deployments();
const CONTRACT = process.env.CONTRACT ?? dep.studio;
const ESCROW = dep.readEscrow;
setContract(CONTRACT);
const rp = JSON.parse(readFileSync(`${process.env.HOME}/.config/genlayer-demos/readproof-keys.json`, "utf8"));
const acct = { sponsor: createAccount(keys.ops()), producer: createAccount(rp.producer), listener: createAccount(rp.listener) };
const C = Object.fromEntries(Object.entries(acct).map(([k, a]) => [k, client(a)]));
const RELAYER = privateKeyToAccount(keys.relayer()).address;
const SHOW = privateKeyToAccount(keys.show()).address;

const OUT = new URL("../docs/v2-run.json", import.meta.url);
const run = existsSync(OUT) ? JSON.parse(readFileSync(OUT, "utf8"))
  : { network: "studio", contract: CONTRACT, escrow: ESCROW, accounts: { ...Object.fromEntries(Object.entries(acct).map(([k, a]) => [k, a.address])), relayer: RELAYER, show: SHOW }, steps: [] };
if (run.contract !== CONTRACT) throw new Error(`docs/v2-run.json is for ${run.contract}`);
const note = (name) => run.steps.find((s) => s.name === name)?.note;

async function step(name, fn) {
  if (run.steps.find((s) => s.name === name)) return console.log(`skip ${name}`), note(name);
  console.log(`\n== ${name}`);
  log.length = 0;
  const result = await fn();
  run.steps.push({ name, at: new Date().toISOString(), note: result ?? null, txs: log.splice(0) });
  Object.assign(run, JSON.parse(JSON.stringify({ reconciliations: [...(run.reconciliations ?? []), ...reconciliations.splice(0)] })));
  writeFileSync(OUT, JSON.stringify(run, null, 2));
  if (result) console.log("  ->", JSON.stringify(result).slice(0, 300));
  return result;
}

const USDC = (n) => BigInt(Math.round(n * 1e6));
const PRICE = USDC(0.5);
const count = async (fn) => (await read(C.sponsor, fn, [0, 200])).length;
const plain = (o) => JSON.parse(JSON.stringify(o instanceof Map ? Object.fromEntries(o) : o,
  (k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Map ? Object.fromEntries(v) : v)));

/** The escrow on Base and the deal on GenLayer must tell the same story: Base holds what was never ordered. */
async function books(label) {
  const deals = (await read(C.sponsor, "get_deals", [0, 100])).map(plain).filter((d) => d.escrow);
  const orders = (await read(C.sponsor, "get_orders", [0, 200])).map(plain);
  const rows = [];
  for (const d of deals) {
    const e = await record(ESCROW, d.escrow);
    const mine = orders.filter((o) => o.deal_id === d.id);
    const settled = [];
    for (const o of mine) if (await isSettled(ESCROW, d.escrow, o.id)) settled.push(o);
    const paid = settled.reduce((a, o) => a + BigInt(o.amount), 0n);
    const ok = e.balance === e.price * BigInt(e.slots) - paid && Number(e.orders) === settled.length;
    rows.push({ label, deal: d.id, escrow: d.escrow, base_balance: e.balance.toString(), orders: mine.length, settled: settled.length, ok });
    console.log(`  books (${label}) ${d.id}: Base holds ${Number(e.balance) / 1e6} USDC = ${Number(e.price * BigInt(e.slots)) / 1e6} - ${Number(paid) / 1e6} settled; ${mine.length} orders, ${settled.length} settled ${ok ? "OK" : "MISMATCH"}`);
    if (!ok) throw new Error("escrow books mismatch");
  }
  run.escrowBooks = [...(run.escrowBooks ?? []), ...rows];
  return rows;
}

async function relayAll() {
  const done = [];
  for (const o of (await read(C.sponsor, "get_orders", [0, 200])).map(plain)) {
    if (await isSettled(ESCROW, o.escrow, o.id)) continue;
    const before = await usdcOf(o.to);
    const tx = await settle(keys.relayer(), ESCROW, o.escrow, o.id, o.to, o.amount);
    const after = await usdcOf(o.to);
    console.log(`  relayed ${o.id} (${o.kind}): ${Number(o.amount) / 1e6} USDC to ${o.to} ${BASESCAN}/tx/${tx}`);
    done.push({ order: o.id, kind: o.kind, to: o.to, amount: o.amount, tx, received: (after - before).toString() });
  }
  return done;
}

async function openEscrowDeal(name, terms, slots, refundAfter, salt = name) {
  const t = { ...terms, terms: termsHash(terms) };
  const base = await step(`Base: the sponsor funds ReadEscrow for ${name}`, async () => {
    const r = await openDeal(keys.ops(), ESCROW, { salt: `${CONTRACT}:${salt}`, court: CONTRACT, relayer: RELAYER, terms: t.terms,
      price: PRICE, slots, refundAfter: Math.floor(Date.parse(refundAfter) / 1000) });
    console.log(`  escrow deal ${r.id} ${BASESCAN}/tx/${r.openTx}`);
    return { ...r, terms: t.terms };
  });
  const args = [terms.feed, terms.appleId, terms.brand, terms.code, terms.points, terms.start, terms.end, terms.survivalDays];
  return { base, args };
}

console.log("contract", CONTRACT, "escrow", ESCROW);
for (const [k, a] of Object.entries(acct)) console.log(k.padEnd(9), a.address);
await fund(acct.sponsor.address, 2n);
await fund(acct.producer.address, 2n);
await fund(acct.listener.address, 2n);
await sleep(3000);

// --- the real show: Podnews Daily, read by Apple and the feed; no wallet in its feed ---------------------------------
const DAILY = { feed: "https://podnews.net/rss", appleId: "1325018583", brand: "Gamut Podcast Network", code: "",
  points: "top 10 network reach | a team that actually emails you back | talk to them if your show should be making more money",
  start: "2026-11-01", end: "2026-11-30", survivalDays: 1 };
const EP20 = "https://podnews.net/update/night-vale-perfume";
const EP23 = "https://podnews.net/update/bouvard-leaves-westwood-one";
const daily = await openEscrowDeal("Podnews Daily", DAILY, 2, "2026-12-23T00:00:00Z");

await step("refused: other terms than the escrow committed to (a promo code added)", () =>
  write(C.sponsor, "sponsor", "open_escrow_deal", [...daily.args.slice(0, 3), "PODNEWS10", ...daily.args.slice(4), daily.base.id], 0n, { expectError: true }).then((r) => r.refused));
await step("refused: someone else binds the sponsor's escrow", () =>
  write(C.producer, "producer", "open_escrow_deal", [...daily.args, daily.base.id], 0n, { expectError: true }).then((r) => r.refused));
const dailyDeal = await step("open: Podnews Daily, paid in USDC from the escrow", async () => {
  const id = `deal_${await count("get_deals")}`;
  await write(C.sponsor, "sponsor", "open_escrow_deal", [...daily.args, daily.base.id]);
  const d = plain(await read(C.sponsor, "get_deal", [id]));
  return { id, escrow: d.escrow, price: d.price, slots: d.slots, refund_after: d.refund_after, show: d.show };
});
await step("refused: the same escrow funds a second deal", () =>
  write(C.sponsor, "sponsor", "open_escrow_deal", [...daily.args, daily.base.id], 0n, { expectError: true }).then((r) => r.refused));

async function deliver(label, deal, guid) {
  return step(`deliver: ${label}`, async () => {
    const id = `read_${await count("get_reads")}`;
    await write(C.producer, "producer", "deliver", [deal, guid]);
    const r = plain(await read(C.sponsor, "get_read", [id]));
    return { id, verdict: r.verdict, code: r.code, state: r.state, price: r.price, why: r.why };
  });
}
const r20 = await deliver("Podnews Daily 20 Nov (Gamut read)", dailyDeal.id, EP20);
const r23 = await deliver("Podnews Daily 23 Nov (Gamut read)", dailyDeal.id, EP23);
await step("books after two reads reserved", () => books("two reads reserved on GenLayer, nothing ordered"));

await step("dispute: a listener stakes 0.05 GEN against the 20 Nov read", async () => {
  await write(C.listener, "listener", "deposit", [], GEN / 20n);
  await write(C.listener, "listener", "dispute", [r20.id]);
  const r = plain(await read(C.sponsor, "get_read", [r20.id]));
  return { read: r20.id, result: JSON.parse(r.dispute_json).verdict === "DELIVERED" ? "DISMISSED" : "UPHELD", bonus: r.bonus };
});
for (const r of [r20, r23]) {
  if (r.state !== "held") continue;
  await step(`confirm: ${r.id}`, async () => {
    await write(C.producer, "producer", "confirm", [r.id]);
    const x = plain(await read(C.sponsor, "get_read", [r.id]));
    const k = JSON.parse(x.confirm_json);
    return { id: r.id, state: x.state, verdict: k.verdict, code: k.code, stands: k.stands, wallet_in_feed: k.facts?.wallet || "none" };
  });
}
await step("books after the confirmations (Podnews declares no wallet: the price waits)", async () => {
  await reconcile(C.sponsor, "GEN: the dismissed stake waits with the read");
  return books("confirmed, awaiting the show's wallet");
});

// --- the demo show: our feed, which declares a wallet; the order is carried to Base -------------------------------
if (process.env.DEMO_FEED) {
  const DEMO = { feed: process.env.DEMO_FEED, appleId: "", brand: "Lumen Notes", code: "LUMEN20",
    points: "notes that sync offline | end-to-end encrypted", start: "2026-12-01", end: "2026-12-14", survivalDays: 1 };
  // An escrow that refunds on 31 Dec is refused: the deal needs the window, 14 days' grace, survival and 7 days.
  const early = await openEscrowDeal("the demo show, refunding too early", DEMO, 2, "2026-12-31T00:00:00Z");
  await step("refused: the escrow refunds before the deal can settle", async () => {
    await write(C.sponsor, "sponsor", "open_escrow_deal", [...early.args, early.base.id], 0n, { expectError: true });
  });
  const demo = await openEscrowDeal("the demo show", DEMO, 2, "2027-01-05T00:00:00Z", "the demo show (refund 5 Jan)");
  const demoDeal = await step("open: the demo show (feed-only), paid in USDC", async () => {
    const id = `deal_${await count("get_deals")}`;
    await write(C.sponsor, "sponsor", "open_escrow_deal", [...demo.args, demo.base.id]);
    return { id };
  });
  const e1 = await deliver("demo show episode 1 (a full read)", demoDeal.id, "readproof-demo-ep1");
  const e2 = await deliver("demo show episode 2 (a talking point missing)", demoDeal.id, "readproof-demo-ep2");
  if (e1.state === "held") {
    await step(`confirm: ${e1.id} (the feed declares the show's wallet)`, async () => {
      await write(C.producer, "producer", "confirm", [e1.id]);
      const x = plain(await read(C.sponsor, "get_read", [e1.id]));
      return { id: e1.id, state: x.state, host_wallet: x.host_wallet, orders: (await read(C.sponsor, "get_orders", [0, 200])).map(plain) };
    });
  }
  await step("relay: the relayer carries every order to ReadEscrow", relayAll);
  await step("books after the relay", async () => {
    await reconcile(C.sponsor, "end of run");
    return books("after the relay");
  });
  run.showUsdc = (await usdcOf(SHOW)).toString();
}

run.deals = Object.fromEntries((await read(C.sponsor, "get_deals", [0, 100])).map(plain).map((d) => [d.id, d]));
run.reads = Object.fromEntries((await read(C.sponsor, "get_reads", [0, 200])).map(plain).map((r) => [r.id, r]));
run.orders = (await read(C.sponsor, "get_orders", [0, 200])).map(plain);
run.totals = JSON.parse(await read(C.sponsor, "totals"));
writeFileSync(OUT, JSON.stringify(run, null, 2));
console.log("\nwrote docs/v2-run.json");
