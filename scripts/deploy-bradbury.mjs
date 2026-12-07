// Deploys contracts/read_proof.bradbury.py to Bradbury testnet (Phase 3), bound to the ReadEscrow on Base Sepolia,
// and records the address in deployments.json.
//
//   node scripts/deploy-bradbury.mjs          (deployer key: ~/.config/genlayer-demos/fieldcall-bradbury-sponsor.json)

import { readFileSync } from "fs";
import { accountFrom, clientFor, feesFor, keyFile, outcome } from "./bradbury.mjs";
import { deployments, saveDeployment } from "./base.mjs";

const escrow = deployments().readEscrow;
const client = clientFor(accountFrom(keyFile("fieldcall-bradbury-sponsor.json")));
const code = readFileSync(new URL("../contracts/read_proof.bradbury.py", import.meta.url), "utf8");
const t0 = Date.now();
const hash = await client.deployContract({ code, args: [escrow], leaderOnly: false, fees: await feesFor(client, { leader: 120n, validator: 120n }) });
console.log("deploy tx", hash);
const r = await outcome(client, hash, t0);
console.log(JSON.stringify(r));
if (!r.ok) process.exit(1);
saveDeployment({ bradbury: r.recipient, bradburyTx: hash });
console.log("contract", r.recipient, "escrow", escrow);
