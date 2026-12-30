export interface Network { fee: string; min: string; time: string }
export interface Asset { name: string; color: string; balance: string; price: number; change: number; networks: Record<string, Network> }

/** What Fakex lists. Balances, prices and fees are made up. */
export const catalog: Record<string, Asset> = {
  BTC: { name: "Bitcoin", color: "#d9822b", balance: "0.4821", price: 91240.5, change: 1.24, networks: {
    Bitcoin: { fee: "0.00004", min: "0.0002", time: "About 30 minutes" } } },
  ETH: { name: "Ethereum", color: "#5b6bbf", balance: "6.204", price: 3318.2, change: -0.82, networks: {
    Ethereum: { fee: "0.0008", min: "0.002", time: "About 3 minutes" },
    Base: { fee: "0.00005", min: "0.001", time: "About 1 minute" },
    Arbitrum: { fee: "0.00006", min: "0.001", time: "About 1 minute" } } },
  USDC: { name: "USD Coin", color: "#2f6fb3", balance: "12480.55", price: 1, change: 0.01, networks: {
    Ethereum: { fee: "2.4", min: "10", time: "About 3 minutes" },
    Base: { fee: "0.05", min: "1", time: "About 1 minute" },
    Arbitrum: { fee: "0.08", min: "1", time: "About 1 minute" },
    Solana: { fee: "0.1", min: "1", time: "Under a minute" } } },
  SOL: { name: "Solana", color: "#7a4fb0", balance: "118.4", price: 187.36, change: 3.41, networks: {
    Solana: { fee: "0.005", min: "0.05", time: "Under a minute" } } },
  USDT: { name: "Tether", color: "#2a8f77", balance: "950", price: 1, change: 0, networks: {
    Ethereum: { fee: "2.6", min: "10", time: "About 3 minutes" },
    Solana: { fee: "0.2", min: "1", time: "Under a minute" } } },
};

/** Money is counted in whole hundred-millionths, never in floating point. */
export const units = (text: string): bigint | null => {
  const match = /^(\d{1,12})(?:\.(\d{1,8}))?$/.exec(text);
  return match ? BigInt(match[1]!) * 100_000_000n + BigInt((match[2] ?? "").padEnd(8, "0")) : null;
};
export const decimal = (value: bigint): string => {
  const digits = value.toString().padStart(9, "0");
  return `${digits.slice(0, -8)}.${digits.slice(-8)}`.replace(/\.?0+$/, "");
};
