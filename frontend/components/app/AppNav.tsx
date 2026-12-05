"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/Mark";
import { explorerAddress } from "@/lib/api";
import { shortAddr, usd } from "@/lib/format";
import { useBalances } from "@/lib/hooks";
import { useWallet } from "@/lib/wallet";
import { Dialog } from "./Dialog";

const LINKS = [
  { href: "/app", label: "This week" },
  { href: "/app/trade", label: "Trade" },
  { href: "/app/stocks", label: "Stocks" },
  { href: "/app/trades", label: "Your trades" },
];

const isActive = (path: string | null, href: string) =>
  href === "/app"
    ? path === "/app" || !!path?.startsWith("/app/m/")
    : href === "/app/trade" || href === "/app/stocks"
      ? !!path?.startsWith(href)
      : !!path?.startsWith(href) || !!path?.startsWith("/app/t/") || !!path?.startsWith("/app/p/");

/** Static shell for the prerender; the live nav (with the current page marked) replaces it. */
export function AppNavShell() {
  return <NavFrame path={null} />;
}

export function AppNav() {
  return <NavFrame path={usePathname()} />;
}

function NavFrame({ path }: { path: string | null }) {
  return (
    <header className="anav">
      <nav className="anav-in" aria-label="App">
        <Link href="/" className="anav-home" aria-label="desk.sol home">
          <Wordmark />
        </Link>
        <ul className="anav-links">
          {LINKS.map((l) => (
            <li key={l.href}>
              <Link href={l.href} aria-current={isActive(path, l.href) ? "page" : undefined}>
                {l.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="anav-right">
          <span
            className="netchip"
            title="desk.sol runs on Solana devnet with test USDC. Nothing here is real money."
          >
            <i aria-hidden="true" />
            <span className="netchip-wide">Test network</span>
            <span className="sr-only">Solana devnet</span>
          </span>
          {path !== null && <WalletArea />}
        </div>
      </nav>
      <ul className="anav-mobile">
        {LINKS.map((l) => (
          <li key={l.href}>
            <Link href={l.href} aria-current={isActive(path, l.href) ? "page" : undefined}>
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </header>
  );
}

function WalletArea() {
  const w = useWallet();
  const [funds, setFunds] = useState(false);
  if (!w.address) {
    return (
      <button
        type="button"
        className="abtn"
        onClick={() => w.setPickerOpen(true)}
        disabled={w.connecting}
      >
        {w.connecting ? "Connecting…" : "Connect wallet"}
      </button>
    );
  }
  return (
    <>
      <button type="button" className="abtn abtn-line anav-funds" onClick={() => setFunds(true)}>
        Add funds
      </button>
      <WalletMenu onFunds={() => setFunds(true)} />
      <AddFunds open={funds} onClose={() => setFunds(false)} />
    </>
  );
}

function WalletMenu({ onFunds }: { onFunds: () => void }) {
  const w = useWallet();
  const bal = useBalances(w.address);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const addr = w.address!;
  return (
    <div className="wallet" ref={root}>
      <button
        ref={btn}
        type="button"
        className="abtn abtn-line wallet-btn"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((o) => !o)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs */}
        {w.wallet?.icon && <img src={w.wallet.icon} alt="" />}
        <span className="num">{shortAddr(addr)}</span>
        {bal.data && <span className="num bal">{usd(bal.data.usdc)}</span>}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <span className="label">Wallet · {w.wallet?.name}</span>
            <div className="menu-bal">
              <span className="dim">Test USDC</span>
              <span className="num">{bal.data ? usd(bal.data.usdc) : "…"}</span>
            </div>
            <div className="menu-bal">
              <span className="dim">SOL for fees</span>
              <span className="num">{bal.data ? bal.data.sol.toFixed(3) : "…"}</span>
            </div>
          </div>
          <button role="menuitem" type="button" onClick={() => (setOpen(false), onFunds())}>
            Add funds
          </button>
          <button
            role="menuitem"
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(addr).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? "Address copied" : "Copy address"}
          </button>
          <a role="menuitem" href={explorerAddress(addr)} target="_blank" rel="noreferrer">
            View on Solana Explorer
          </a>
          <button
            role="menuitem"
            type="button"
            onClick={() => (setOpen(false), void w.disconnect())}
          >
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}

/** App-wide wallet picker. Lists every wallet-standard Solana wallet in this browser. */
export function ConnectDialog() {
  const w = useWallet();
  const [err, setErr] = useState<string | null>(null);
  return (
    <Dialog
      open={w.pickerOpen}
      onClose={() => (w.setPickerOpen(false), setErr(null))}
      title="Connect a wallet"
    >
      {w.wallets.length ? (
        <ul className="wlist">
          {w.wallets.map((x) => (
            <li key={x.name}>
              <button
                type="button"
                disabled={w.connecting}
                onClick={() => {
                  setErr(null);
                  w.connect(x).catch(() =>
                    setErr(`${x.name} didn't connect. Open it, unlock it, and try again.`),
                  );
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs */}
                <img src={x.icon} alt="" />
                {x.name}
                <span className="tail">Detected</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <p>No Solana wallet found in this browser. Install one, then come back to this page.</p>
          <ul className="wlist">
            {[
              ["Phantom", "https://phantom.com/download"],
              ["Solflare", "https://solflare.com/download"],
              ["Backpack", "https://backpack.app/downloads"],
            ].map(([n, href]) => (
              <li key={n}>
                <a href={href} target="_blank" rel="noreferrer">
                  {n}
                  <span className="tail">Install ↗</span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      {err && <p className="note note-bad">{err}</p>}
      <p className="fine2">
        Switch the wallet to Solana devnet. desk.sol never holds your funds and never signs for you.
      </p>
    </Dialog>
  );
}

type FundResult = { usdc: "sent" | "wait" | "failed"; sol: "sent" | "skipped" | "failed" };

function AddFunds({ open, onClose }: { open: boolean; onClose: () => void }) {
  const w = useWallet();
  const bal = useBalances(open ? w.address : null);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<FundResult | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function add() {
    setBusy(true);
    setErr(null);
    setRes(null);
    try {
      const r = await fetch("/api/funds", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wallet: w.address }),
      });
      if (!r.ok) throw new Error();
      setRes((await r.json()) as FundResult);
      setTimeout(bal.reload, 2500);
    } catch {
      setErr("That didn't go through. Nothing changed in your wallet. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Add funds">
      <p>
        On the test network, funds are free: 1,000 test USDC once an hour, and a little SOL for
        network fees when you run low.
      </p>
      <div className="balrow">
        <div>
          <span className="label">Test USDC</span>
          <span className="num v">
            {bal.data ? (
              usd(bal.data.usdc)
            ) : (
              <span className="sk" style={{ width: 90, height: 22 }} />
            )}
          </span>
        </div>
        <div>
          <span className="label">SOL for fees</span>
          <span className="num v">
            {bal.data ? (
              bal.data.sol.toFixed(3)
            ) : (
              <span className="sk" style={{ width: 60, height: 22 }} />
            )}
          </span>
        </div>
      </div>
      {res && (
        <div aria-live="polite" style={{ display: "grid", gap: 8 }}>
          {res.usdc === "sent" && (
            <p className="note note-ok">
              1,000 test USDC is on its way. It lands in a few seconds.
            </p>
          )}
          {res.usdc === "wait" && (
            <p className="note note-warn">You already got test USDC this hour. Try again later.</p>
          )}
          {res.usdc === "failed" && (
            <p className="note note-bad">
              The test USDC faucet didn&apos;t answer. Try again in a minute.
            </p>
          )}
          {res.sol === "sent" && (
            <p className="note note-ok">0.2 SOL for network fees is on its way.</p>
          )}
          {res.sol === "failed" && (
            <p className="note note-warn">
              The SOL faucet is busy. Get devnet SOL at{" "}
              <a
                className="textlink"
                href="https://faucet.solana.com"
                target="_blank"
                rel="noreferrer"
              >
                faucet.solana.com
              </a>
              .
            </p>
          )}
        </div>
      )}
      {err && (
        <p className="note note-bad" aria-live="polite">
          {err}
        </p>
      )}
      <button
        type="button"
        className="abtn abtn-go abtn-lg abtn-block"
        onClick={add}
        disabled={busy}
      >
        {busy ? "Adding…" : "Add 1,000 test USDC"}
      </button>
    </Dialog>
  );
}
