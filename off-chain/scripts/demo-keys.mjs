// Throwaway keys for the local devnet demo. Prints shell assignments.
// Never use these on a real network.
import { MeshWallet } from "@meshsdk/core";

const make = async () => {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
  await wallet.init();
  return { words: words.join(" "), address: await wallet.getChangeAddress() };
};

const [owner, agent, alice, bob] = await Promise.all([make(), make(), make(), make()]);
console.log(`OWNER_MNEMONIC='${owner.words}'`);
console.log(`AGENT_MNEMONIC='${agent.words}'`);
console.log(`ALLOWLIST='["${alice.address}","${bob.address}"]'`);
console.log(`API_KEY='demo-${crypto.randomUUID()}'`);
