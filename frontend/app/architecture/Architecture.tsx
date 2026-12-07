"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { gsap, ScrollTrigger, reducedMotion } from "@/components/motion";
import s from "./architecture.module.css";

type Kind = "user" | "chain" | "ext" | "money" | "bad" | "check";
type Lane = "trader" | "market" | "holder";
type Node = { id: string; lane: Lane; col: number; kind: Kind; t: string; d?: string; x?: string; round?: boolean };

const LANES: { id: Lane; label: string }[] = [
  { id: "trader", label: "Perp trader" },
  { id: "market", label: "Refund market · pm-AMM" },
  { id: "holder", label: "Tokenized stock holder" },
];

const NODES: Node[] = [
  { id: "T", lane: "trader", col: 1, kind: "user", t: "👤 Perp trader", d: "wallet, one signer", round: true },
  { id: "OPEN", lane: "trader", col: 2, kind: "chain", t: "📊 Trade on desk.sol", d: "long NVDA 10×, refund on", x: "POST /refunded → post_prices + open_event_trade + register_refunded_trade, one v0 tx" },
  { id: "IMP", lane: "trader", col: 2, kind: "ext", t: "📥 Import a position", d: "already open on Phoenix", x: "Phoenix trader state → POST /cover" },
  { id: "PROT", lane: "trader", col: 3, kind: "user", t: "🛡️ Protect", d: "one signature", x: "desk_router::protect_position" },
  { id: "I2", lane: "trader", col: 4, kind: "check", t: "🔒 Invariant I2", d: "re-runs the perp's liq math on-chain", x: "require!(liq_price ≥ L)" },
  { id: "NO", lane: "trader", col: 4, kind: "bad", t: "❌ Tx reverts", d: "no refund sold, nothing spent" },
  { id: "LIQ", lane: "trader", col: 7, kind: "bad", t: "💥 Liquidated", d: "mark touched L", x: "desk_perp_sim::liquidate" },
  { id: "HOLD", lane: "trader", col: 7, kind: "money", t: "🟢 Position lives", d: "mark never touched L" },
  { id: "PAY", lane: "trader", col: 8, kind: "money", t: "💸 USDC refund", d: "−$43 worst case, not −$100", x: "desk_router::claim_cover (permissionless)" },

  { id: "INIT", lane: "market", col: 4, kind: "chain", t: "🏗️ pm-AMM market init", d: "50/50 start, vault seed as LP", x: "initialize_market + deposit_liquidity + init_hour_book" },
  { id: "MKT", lane: "market", col: 5, kind: "chain", t: "🎯 Buy YES on pm-AMM", d: "“NVDA touches L?” priced by the pm-AMM curve, 2% fee; YES held in program escrow", x: "pm-AMM swap, depth ∝ √(T−t)" },
  { id: "PX", lane: "market", col: 6, kind: "ext", t: "📈 Phoenix mark", d: "relayed every tick, every post stored", x: "desk_perp_sim::post_prices" },
  { id: "RY", lane: "market", col: 7, kind: "money", t: "✅ pm-AMM resolves YES", d: "any post in window ≤ L", x: "resolve → winning_side = 1" },
  { id: "RN", lane: "market", col: 8, kind: "chain", t: "⏹️ pm-AMM resolves NO", d: "window closes untouched", x: "resolve → winning_side = 2" },

  { id: "H", lane: "holder", col: 1, kind: "user", t: "👤 Stock holder", d: "TSLAx sitting idle", round: true },
  { id: "DEP", lane: "holder", col: 2, kind: "user", t: "🪙 Deposit TSLAx", d: "mints Earn shares", x: "desk_vault::deposit" },
  { id: "VAULT", lane: "holder", col: 3, kind: "chain", t: "🏦 Delta-neutral vault", d: "spot long + perp short", x: "desk_vault::open_short" },
  { id: "TFE", lane: "holder", col: 3, kind: "user", t: "⚡ Trade from Earn", d: "shares as collateral, $0 USDC", x: "desk_vault::margin_open" },
  { id: "SELL", lane: "holder", col: 4, kind: "chain", t: "📤 Seeds liquidity", d: "vault is the NO side", x: "desk_vault::pm_lp" },
  { id: "EARN", lane: "holder", col: 8, kind: "money", t: "💰 Yield", d: "premiums + funding", x: "accrue_funding, close_seed" },
];

const EDGES: [string, string, string?][] = [
  ["T", "OPEN", "new trade"], ["T", "IMP", "has one"],
  ["OPEN", "PROT"], ["IMP", "PROT"], ["PROT", "I2"], ["I2", "NO", "no"], ["I2", "MKT", "yes"],
  ["H", "DEP"], ["DEP", "VAULT"], ["VAULT", "SELL"], ["SELL", "INIT", "seed"], ["INIT", "MKT"], ["VAULT", "TFE"], ["TFE", "OPEN", "margin"],
  ["MKT", "PX"], ["PX", "LIQ", "touches L"], ["PX", "HOLD", "never"], ["LIQ", "RY"], ["RY", "PAY"],
  ["HOLD", "RN"], ["RN", "EARN", "premium"], ["VAULT", "EARN", "funding"],
];

const STEPS: { nodes: string[]; title: string; body: string }[] = [
  { nodes: ["T", "H"], title: "Two actors", body: "A perp trader who wants leverage with a floor, and a tokenized stock holder who wants yield. Each signs once from their own wallet." },
  { nodes: ["OPEN", "IMP"], title: "Entry: new trade or import", body: "The api builds one transaction: a price post, open_event_trade on the touch market and register_refunded_trade on desk_router. Or it reads an existing Phoenix position and builds a cover for it." },
  { nodes: ["PROT", "I2", "NO"], title: "protect_position and invariant I2", body: "desk_router reads margin, size and entry from the position account and re-runs the perp's liquidation math. If any price could liquidate without touching L, the tx reverts." },
  { nodes: ["DEP", "VAULT", "SELL", "INIT"], title: "The vault seeds pm-AMM", body: "desk_vault takes TSLAx, mints Earn shares and opens a perp short to stay delta-neutral. The creator worker opens each pm-AMM market at 50/50 in one tx (initialize_market + deposit_liquidity + init_hour_book) and the vault is the LP via pm_lp." },
  { nodes: ["MKT"], title: "Buying YES on the pm-AMM", body: "The premium swaps into YES on “touches L before window end”. pm-AMM prices it on its curve with a 2% fee; its liquidity decays with √(T−t), so the api re-quotes against live pool depth. YES sits in a program-owned escrow only claim_cover can move." },
  { nodes: ["PX"], title: "Price relay", body: "The relay worker posts the live Phoenix mark on-chain via post_prices every tick. Liquidation and resolution read the same price, so they can't disagree." },
  { nodes: ["LIQ", "RY", "PAY"], title: "Path A: touched", body: "The mark crosses L, desk_perp_sim::liquidate closes the perp, the resolver checks every stored post in the window and resolves the pm-AMM market YES (winning_side = 1), and a claimer calls the permissionless claim_cover. USDC lands with no action from the trader." },
  { nodes: ["HOLD", "RN", "EARN"], title: "Path B: untouched", body: "The window closes, pm-AMM resolves NO (winning_side = 2), the vault's NO side keeps the premium (close_seed), and funding from the short accrues on top (accrue_funding)." },
  { nodes: ["TFE"], title: "Trade from Earn", body: "margin_open lends USDC against locked Earn shares to open a leveraged perp. The shares keep earning; margin_settle repays on close." },
];

const stepOf = new Map<string, number>();
STEPS.forEach((st, i) => st.nodes.forEach((n) => stepOf.set(n, i)));
const edgeStep = (a: string, b: string) => Math.max(stepOf.get(a)!, stepOf.get(b)!);

type Path = { d: string; lx: number; ly: number; label?: string; step: number; key: string };

export function Architecture() {
  const pinRef = useRef<HTMLElement>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(STEPS.length - 1);
  const [paths, setPaths] = useState<Path[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });

  // Route arrows from the laid-out boxes.
  useLayoutEffect(() => {
    const board = boardRef.current!;
    const measure = () => {
      const b = board.getBoundingClientRect();
      const box = (id: string) => {
        const r = board.querySelector(`[data-node="${id}"]`)!.getBoundingClientRect();
        return { l: r.left - b.left, r: r.right - b.left, t: r.top - b.top, bm: r.bottom - b.top, cx: r.left - b.left + r.width / 2, cy: r.top - b.top + r.height / 2 };
      };
      setSize({ w: b.width, h: b.height });
      setPaths(EDGES.map(([a, z, label]) => {
        const A = box(a), Z = box(z);
        let d: string, lx: number, ly: number;
        if (Z.l > A.r + 4) {
          const mx = (A.r + Z.l) / 2;
          d = `M${A.r} ${A.cy} H${mx} V${Z.cy} H${Z.l - 2}`;
          lx = mx; ly = Math.abs(Z.cy - A.cy) < 4 ? A.cy - 8 : (A.cy + Z.cy) / 2;
        } else if (Math.abs(A.cx - Z.cx) < 4) {
          const down = Z.t > A.bm;
          d = down ? `M${A.cx} ${A.bm} V${Z.t - 2}` : `M${A.cx} ${A.t} V${Z.bm + 2}`;
          lx = A.cx + 14; ly = down ? (A.bm + Z.t) / 2 : (A.t + Z.bm) / 2;
        } else {
          // backwards: leave from the top/bottom, travel, come in from the left
          const up = Z.cy < A.cy;
          const y0 = up ? A.t : A.bm;
          const gx = Z.l - 18;
          d = `M${A.cx} ${y0} V${(y0 + Z.cy) / 2} H${gx} V${Z.cy} H${Z.l - 2}`;
          lx = (A.cx + gx) / 2; ly = (y0 + Z.cy) / 2 - 8;
        }
        return { d, lx, ly, label, step: edgeStep(a, z), key: `${a}-${z}` };
      }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(board);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (reducedMotion()) return;
    setStep(0);
    let st: ScrollTrigger | undefined;
    const ctx = gsap.context(() => {
      st = ScrollTrigger.create({
        trigger: pinRef.current,
        start: "top top",
        end: `+=${STEPS.length * 450}`,
        pin: true,
        onUpdate: (self) => setStep(Math.min(STEPS.length - 1, Math.floor(self.progress * STEPS.length))),
      });
    });
    // Arrow keys step through: scroll to the middle of the target step's slice.
    let cur = 0;
    const onKey = (e: KeyboardEvent) => {
      if (!st || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      const now = Math.min(STEPS.length - 1, Math.max(0, Math.floor(st.progress * STEPS.length)));
      if (st.progress <= 0 || st.progress >= 1) cur = st.progress >= 1 ? STEPS.length - 1 : 0; else cur = now;
      const next = Math.min(STEPS.length - 1, Math.max(0, cur + (e.key === "ArrowRight" ? 1 : -1)));
      e.preventDefault();
      cur = next;
      window.scrollTo({ top: st.start + ((next + 0.5) / STEPS.length) * (st.end - st.start), behavior: "smooth" });
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); ctx.revert(); };
  }, []);

  const st = STEPS[step];
  const vis = (n: number) => (n > step ? s.off : n === step ? s.now : "");

  return (
    <main className={s.page}>
      <section ref={pinRef} className={s.stage}>
        <header className={s.head}>
          <h1>How desk.sol works</h1>
          <div className={s.legend}>
            <span className={s.user}>People</span>
            <span className={s.chain}>desk.sol on Solana</span>
            <span className={s.ext}>Phoenix</span>
            <span className={s.money}>Money</span>
            <span className={s.bad}>Liquidation</span>
            <span className={s.check}>Safety check</span>
          </div>
        </header>

        <div ref={boardRef} className={s.board}>
          {LANES.map((l, li) => (
            <div key={l.id} className={`${s.lane} ${s[`lane_${l.id}`]}`} style={{ gridRow: li + 1 }}>
              <span className={s.laneLabel}>{l.label}</span>
            </div>
          ))}
          {LANES.map((l, li) =>
            [...new Set(NODES.filter((n) => n.lane === l.id).map((n) => n.col))].map((col) => (
              <div key={`${l.id}${col}`} className={s.cell} style={{ gridRow: li + 1, gridColumn: col }}>
                {NODES.filter((n) => n.lane === l.id && n.col === col).map((n) => (
                  <div key={n.id} data-node={n.id} className={`${s.node} ${s[n.kind]} ${n.round ? s.round : ""} ${vis(stepOf.get(n.id)!)}`}>
                    <strong>{n.t}</strong>
                    {n.d && <span>{n.d}</span>}
                    {n.x && <code>{n.x}</code>}
                  </div>
                ))}
              </div>
            ))
          )}
          <svg className={s.wires} width={size.w} height={size.h} aria-hidden>
            <defs>
              <marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" fill="#c9ccbb" />
              </marker>
            </defs>
            {paths.map((p) => (
              <g key={p.key} className={`${s.wire} ${vis(p.step)}`}>
                <path d={p.d} markerEnd="url(#arr)" pathLength={1} />
                {p.label && <text x={p.lx} y={p.ly} textAnchor="middle">{p.label}</text>}
              </g>
            ))}
          </svg>
        </div>

        <div className={s.caption} aria-live="polite">
          <span className={s.count}>{String(step + 1).padStart(2, "0")} / {String(STEPS.length).padStart(2, "0")}</span>
          <div>
            <h2>{st.title}</h2>
            <p>{st.body}</p>
          </div>
          <div className={s.dots}>
            {STEPS.map((_, i) => <i key={i} className={i <= step ? s.dotOn : undefined} />)}
          </div>
        </div>
      </section>
    </main>
  );
}
