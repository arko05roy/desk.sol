"use client";

import { getWallets } from "@wallet-standard/app";
import type { Wallet, WalletAccount } from "@wallet-standard/base";
import {
  StandardConnect,
  StandardDisconnect,
  StandardEvents,
  type StandardConnectFeature,
  type StandardDisconnectFeature,
  type StandardEventsFeature,
} from "@wallet-standard/features";
import { SolanaSignTransaction, type SolanaSignTransactionFeature } from "@solana/wallet-standard-features";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { CHAIN } from "./api";

/**
 * Wallet-standard, no adapter layer: any Solana wallet that registers itself (Phantom,
 * Solflare, Backpack, ...) shows up. The app only needs connect + signTransaction: the open
 * transaction arrives already carrying the price-relay signature, so we sign, never rebuild.
 */

const LAST = "desk.wallet";

const usable = (w: Wallet) =>
  StandardConnect in w.features && SolanaSignTransaction in w.features && w.chains.some((c) => c.startsWith("solana:"));

type Ctx = {
  wallets: readonly Wallet[];
  wallet: Wallet | null;
  account: WalletAccount | null;
  address: string | null;
  connecting: boolean;
  connect: (w: Wallet) => Promise<void>;
  disconnect: () => Promise<void>;
  signTransaction: (tx: Uint8Array) => Promise<Uint8Array>;
  /** The connect picker is app-wide so any "Connect" button can open it. */
  pickerOpen: boolean;
  setPickerOpen: (open: boolean) => void;
};

const WalletCtx = createContext<Ctx | null>(null);

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallets, setWallets] = useState<readonly Wallet[]>([]);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [account, setAccount] = useState<WalletAccount | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    const api = getWallets();
    const sync = () => setWallets(api.get().filter(usable));
    sync();
    const offR = api.on("register", sync);
    const offU = api.on("unregister", sync);
    return () => {
      offR();
      offU();
    };
  }, []);

  const connect = useCallback(async (w: Wallet, silent = false) => {
    setConnecting(true);
    try {
      const { accounts } = await (w.features[StandardConnect] as StandardConnectFeature[typeof StandardConnect]).connect(
        silent ? { silent: true } : undefined,
      );
      const acc = accounts.find((a) => a.chains.some((c) => c.startsWith("solana:"))) ?? accounts[0] ?? null;
      if (!acc) return;
      setWallet(w);
      setAccount(acc);
      localStorage.setItem(LAST, w.name);
      setPickerOpen(false);
    } finally {
      setConnecting(false);
    }
  }, []);

  // Reconnect quietly to the wallet used last time (no popup if the wallet needs approval).
  useEffect(() => {
    if (wallet) return;
    const last = localStorage.getItem(LAST);
    const w = last ? wallets.find((x) => x.name === last) : undefined;
    if (!w) return;
    const t = setTimeout(() => connect(w, true).catch(() => {}), 0);
    return () => clearTimeout(t);
  }, [wallets, wallet, connect]);

  // Account switched or revoked inside the wallet.
  useEffect(() => {
    if (!wallet || !(StandardEvents in wallet.features)) return;
    return (wallet.features[StandardEvents] as StandardEventsFeature[typeof StandardEvents]).on("change", ({ accounts }) => {
      if (!accounts) return;
      setAccount(accounts[0] ?? null);
      if (!accounts.length) setWallet(null);
    });
  }, [wallet]);

  const disconnect = useCallback(async () => {
    if (wallet && StandardDisconnect in wallet.features) {
      await (wallet.features[StandardDisconnect] as StandardDisconnectFeature[typeof StandardDisconnect]).disconnect().catch(() => {});
    }
    localStorage.removeItem(LAST);
    setWallet(null);
    setAccount(null);
  }, [wallet]);

  const signTransaction = useCallback(
    async (tx: Uint8Array) => {
      if (!wallet || !account) throw new Error("No wallet connected");
      const f = wallet.features[SolanaSignTransaction] as SolanaSignTransactionFeature[typeof SolanaSignTransaction];
      const [out] = await f.signTransaction({ account, transaction: tx, chain: CHAIN });
      if (!out) throw new Error("The wallet returned nothing");
      return out.signedTransaction;
    },
    [wallet, account],
  );

  const value = useMemo<Ctx>(
    () => ({
      wallets,
      wallet,
      account,
      address: account?.address ?? null,
      connecting,
      connect: (w) => connect(w),
      disconnect,
      signTransaction,
      pickerOpen,
      setPickerOpen,
    }),
    [wallets, wallet, account, connecting, connect, disconnect, signTransaction, pickerOpen],
  );
  return <WalletCtx.Provider value={value}>{children}</WalletCtx.Provider>;
}

export function useWallet() {
  const c = useContext(WalletCtx);
  if (!c) throw new Error("useWallet outside WalletProvider");
  return c;
}
