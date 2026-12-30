const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Bytes(text: string): number {
  let value = 0n;
  for (const letter of text) {
    const digit = BASE58.indexOf(letter);
    if (digit < 0) return -1;
    value = value * 58n + BigInt(digit);
  }
  const leading = text.match(/^1*/)![0].length;
  return leading + (value ? Math.ceil(value.toString(16).length / 2) : 0);
}

const EVM = ["Ethereum", "Base", "Arbitrum", "Polygon"];

/** Whether an address has the right shape for a network. It cannot tell whose address it is. */
export function addressFits(network: string, address: string): boolean {
  if (EVM.includes(network)) return /^0x[0-9a-fA-F]{40}$/.test(address);
  if (network === "Solana") return /^.{32,44}$/.test(address) && base58Bytes(address) === 32;
  if (network === "Bitcoin") return /^bc1[02-9ac-hj-np-z]{11,71}$/.test(address) || (/^[13].{25,34}$/.test(address) && base58Bytes(address) === 25);
  return false;
}
