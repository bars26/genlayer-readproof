// Deploys ReadEscrow (evm/src/ReadEscrow.sol, built with `forge build` in evm/) to Base Sepolia for Circle's USDC,
// from the ops key, and records the address in deployments.json.
//
//   (cd evm && forge build) && node scripts/deploy-escrow.mjs

import { artifact, base, keys, saveDeployment, USDC, wallet, BASESCAN } from "./base.mjs";

const w = wallet(keys.ops());
const hash = await w.deployContract({ abi: artifact.abi, bytecode: artifact.bytecode.object, args: [USDC] });
const rc = await base.waitForTransactionReceipt({ hash });
if (rc.status !== "success") throw new Error(`deploy reverted ${hash}`);
saveDeployment({ readEscrow: rc.contractAddress, readEscrowTx: hash, usdc: USDC, baseChainId: 84532 });
console.log("ReadEscrow", rc.contractAddress, `${BASESCAN}/tx/${hash}`);
