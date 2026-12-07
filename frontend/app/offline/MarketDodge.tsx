"use client";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import s from "./offline.module.css";

/**
 * Market Dodge: stocks fall through the whole section; the desk.sol mark rides the bottom
 * edge and has to dodge everything. Score = seconds survived. Plays itself until the visitor
 * moves into the section.
 */
const QUOTES: Record<string, string> = {
  NVDA: "Taken out by NVDA. Even the GPUs that trained the AI that wrote this page couldn’t save you.",
  AAPL: "Hit by AAPL. A fix ships in the next update, which costs $999.",
  TSLA: "TSLA got you. Full self-dodging is coming next year. Every year.",
  MSFT: "MSFT hit you. Have you tried turning yourself off and on again?",
  META: "META got you. Your death has been shared with 3 billion friends and 4,000 advertisers.",
  GOOGL: "GOOGL hit you. You can search “how to dodge” on the way down.",
  AMZN: "AMZN got you. Delivered in under two seconds, no Prime needed.",
  NFLX: "NFLX hit you. Are you still playing?",
  COIN: "COIN got you. Funds are safe. You are not.",
  HOOD: "HOOD hit you. Commission-free, consequence-full.",
  PLTR: "PLTR saw this coming three seconds ago. They didn’t tell you.",
  AMD: "AMD got you. Second place in GPUs, first place in hitting you.",
  MSTR: "MSTR hit you. It’s just Bitcoin wearing a company as a hat.",
  ORCL: "ORCL got you. Your licence to dodge has expired. Please contact sales.",
};
const STOCKS = Object.keys(QUOTES);
const IDLE_QUOTE = "This game runs in your browser, which makes it the only part of desk.sol that’s currently online.";
const RANK = (sec: number) =>
  sec < 5 ? "Liquidated on open" : sec < 15 ? "Paper hands" : sec < 30 ? "Retail survivor" : sec < 60 ? "Risk desk material" : "Hire this person";

type Drop = { x: number; y: number; vy: number; vx: number; rot: number; vr: number; r: number; sym: string; passed: boolean };
type Fx = { x: number; y: number; vx: number; vy: number; life: number; max: number; c: string; ring?: boolean };
type Hud = { mode: "auto" | "play" | "dead"; time: number; best: number; dodged: number; quote: string; by: string; rank: string; level: number; crash: boolean; newBest: boolean };

export function MarketDodge({ children }: { children: ReactNode }) {
  const wrap = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  const [hud, setHud] = useState<Hud>({ mode: "auto", time: 0, best: 0, dodged: 0, quote: IDLE_QUOTE, by: "", rank: "", level: 1, crash: false, newBest: false });

  const touch = useSyncExternalStore(
    () => () => {},
    () => matchMedia("(pointer: coarse)").matches,
    () => false,
  );

  useEffect(() => {
    const el = wrap.current!, cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const imgs = new Map<string, HTMLImageElement>();
    for (const sym of STOCKS) { const im = new Image(); im.src = `/logos/${sym}.svg`; imgs.set(sym, im); }

    let W = 0, H = 0, dpr = 1, raf = 0, visible = false, t = 0;
    let drops: Drop[] = [], fx: Fx[] = [];
    let px = 0, tx = 0, pvx = 0, hurt = 0, shake = 0;
    let mode: Hud["mode"] = "auto", lastMove = 0, spawn = 0, runFrames = 0, dodged = 0, deadAt = 0;
    let best = Number(localStorage.getItem("marketdodge-best") || 0);
    let quote = IDLE_QUOTE, by = "", rank = "", crashT = 0, newBest = false;

    const secs = () => Math.round((runFrames / 60) * 10) / 10;
    const sync = () => setHud({ mode, time: secs(), best, dodged, quote, by, rank, level: mode === "play" ? Math.floor(level()) + 1 : 1, crash: crashT > 0, newBest });
    const resize = () => {
      const r = el.getBoundingClientRect();
      dpr = Math.min(2, devicePixelRatio || 1);
      W = r.width; H = r.height;
      cv.width = W * dpr; cv.height = H * dpr;
      if (!px) px = tx = W / 2;
    };
    const floor = () => H - 40;
    const level = () => Math.min(3, runFrames / (60 * 25)); // +1 every 25s, keeps climbing to 3

    const zoneTop = () => (W < 700 ? Math.max(-40, floor() - 560) : -40); // mobile: drop just above the score + floor
    const add = (y = zoneTop()) => {
      const lv = mode === "play" ? level() : 0.25;
      drops.push({
        x: 24 + Math.random() * (W - 48), y, vy: 1 + Math.random() * 1.2 + lv * 1.6, vx: (Math.random() - 0.5) * (0.5 + lv * 0.9),
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.05, r: 15 + Math.random() * 9,
        sym: STOCKS[(Math.random() * STOCKS.length) | 0], passed: false,
      });
    };
    const burst = (x: number, y: number, c: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, sp = 1 + Math.random() * 3.5;
        fx.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 1.5, life: 44, max: 44, c });
      }
      fx.push({ x, y, vx: 0, vy: 0, life: 28, max: 28, c, ring: true });
    };
    const start = () => { newBest = false; mode = "play"; runFrames = 0; dodged = 0; drops = drops.filter((d) => d.y < zoneTop() + (floor() - zoneTop()) * 0.4); sync(); };

    const drawMark = (x: number, y: number) => {
      const w = 48, h = 44;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(Math.max(-0.3, Math.min(0.3, pvx * 0.02)));
      const g = ctx.createRadialGradient(0, 2, 0, 0, 2, 60);
      g.addColorStop(0, hurt > 0 ? "rgba(255,92,92,0.5)" : "rgba(231,233,214,0.18)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.fillRect(-70, -30, 140, 50);
      ctx.fillStyle = hurt > 0 && t % 6 < 3 ? "#ff5c5c" : "#e7e9d6";
      ctx.shadowColor = "rgba(0,0,0,0.5)"; ctx.shadowBlur = 16; ctx.shadowOffsetY = 6;
      ctx.beginPath();
      ctx.moveTo(-w / 2, 0); ctx.lineTo(-w / 2, -h + 6); ctx.quadraticCurveTo(-w / 2, -h, -w / 2 + 6, -h);
      ctx.lineTo(w / 2 - 6, -h); ctx.quadraticCurveTo(w / 2, -h, w / 2, -h + 6); ctx.lineTo(w / 2, 0);
      ctx.lineTo(w * 0.16, 0); ctx.lineTo(w * 0.16, -h * 0.62); ctx.lineTo(-w * 0.16, -h * 0.62); ctx.lineTo(-w * 0.16, 0);
      ctx.closePath(); ctx.fill();
      ctx.shadowColor = "transparent";
      // nervous eyes: glance at whatever is closest overhead; X-ed out when dead
      let near: Drop | null = null;
      for (const d of drops) if (d.y < y && (!near || d.y > near.y) && Math.abs(d.x - x) < 160) near = d;
      const lx = near ? Math.max(-3, Math.min(3, (near.x - x) / 30)) : pvx * 0.4;
      ctx.fillStyle = "#0b0b0b";
      if (mode === "dead") { ctx.fillRect(-14, -h + 13, 6, 2); ctx.fillRect(8, -h + 13, 6, 2); }
      else { ctx.fillRect(-12 + lx, -h + 10 - (near ? 2 : 0), 4, 6); ctx.fillRect(8 + lx, -h + 10 - (near ? 2 : 0), 4, 6); }
      ctx.restore();
    };
    const drawCoin = (d: Drop) => {
      ctx.save();
      ctx.translate(d.x, d.y); ctx.rotate(d.rot);
      ctx.scale(Math.abs(Math.cos(t / 40 + d.x)) * 0.35 + 0.65, 1);
      ctx.shadowColor = "rgba(0,0,0,0.45)"; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6;
      ctx.fillStyle = "#e7e9d6";
      ctx.beginPath(); ctx.arc(0, 0, d.r, 0, 6.28); ctx.fill();
      ctx.shadowColor = "transparent";
      const im = imgs.get(d.sym);
      if (im?.complete && im.naturalWidth) {
        ctx.save(); ctx.beginPath(); ctx.arc(0, 0, d.r - 3, 0, 6.28); ctx.clip();
        const s2 = (d.r - 3) * 2; ctx.drawImage(im, -s2 / 2, -s2 / 2, s2, s2);
        ctx.restore();
      }
      ctx.restore();
    };
    const frame = () => {
      t++;
      const fl = floor();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);
      if (shake > 0) { ctx.translate((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake); shake *= 0.88; if (shake < 0.3) shake = 0; }

      ctx.fillStyle = "rgba(231,233,214,0.12)"; ctx.fillRect(0, fl + 1, W, 1);
      for (let x = -((t * (mode === "play" ? 1 + level() * 2 : 0.6)) % 40); x < W; x += 40) ctx.fillRect(x, fl + 6, 1, 4);

      // hand back to autopilot after 4s without input
      if (mode === "play" && performance.now() - lastMove > 4000) { mode = "auto"; sync(); }
      if (mode === "auto") {
        let bestX = px, bestRisk = 1e9;
        for (let cx = 40; cx < W - 40; cx += 20) {
          let risk = Math.abs(cx - px) * 0.02;
          for (const d of drops) if (d.y > fl - Math.min(260, fl - zoneTop()) && d.y < fl && Math.abs(d.x - cx) < 60) risk += (d.y / fl) * 10;
          if (risk < bestRisk) { bestRisk = risk; bestX = cx; }
        }
        tx = bestX;
      }
      if (mode !== "dead") {
        const npx = px + (tx - px) * (mode === "auto" ? 0.08 : 0.2);
        pvx = npx - px; px = npx;
      } else pvx *= 0.9;
      if (hurt > 0) hurt--;
      if (mode === "play") {
        runFrames++;
        if (runFrames % 30 === 0 || runFrames % 720 === 1) sync();
        // market crash: every 12s a wall of stocks with one gap
        if (runFrames % 720 === 0) {
          const z = zoneTop();
          const n = Math.max(4, Math.floor(W / 90)), gap = Math.floor(Math.random() * n);
          for (let i = 0; i < n; i++) if (i !== gap && i !== gap + 1) { add(z - Math.random() * 30); drops[drops.length - 1].x = (i + 0.5) * (W / n); }
          crashT = 90;
        }
      }
      if (crashT > 0) crashT--;

      if (--spawn <= 0) {
        add();
        const lv = mode === "play" ? level() : 0.2;
        const wf = Math.max(0.4, Math.min(1, W / 1100)); // narrow screens get fewer stocks
        spawn = (Math.max(5, 26 - lv * 7) + Math.random() * Math.max(4, 24 - lv * 6)) / wf;
      }

      for (const d of drops) { d.vy = Math.min(d.vy + 0.03 + (mode === "play" ? level() * 0.012 : 0), 7 + level() * 2.5); d.y += d.vy; d.x += d.vx; d.rot += d.vr; }
      drops = drops.filter((d) => {
        const hitW = d.r * 0.8 + 20;
        const bottom = d.y + d.r * 0.8;
        const hit = mode !== "dead" && bottom > fl - 40 && d.y < fl && Math.abs(d.x - px) < hitW;
        if (hit) {
          burst(d.x, d.y, "#ff5c5c", 22);
          if (mode === "play") {
            const sec = secs();
            mode = "dead"; deadAt = performance.now(); hurt = 50; shake = 14;
            quote = QUOTES[d.sym]; by = d.sym; rank = RANK(sec);
            newBest = sec > best; if (newBest) { best = sec; localStorage.setItem("marketdodge-best", String(best)); }
            sync();
          } else hurt = 20;
          return false;
        }
        if (!d.passed && d.y > fl) { d.passed = true; if (mode === "play") dodged++; }
        return d.y < H + 60;
      });

      const zt = zoneTop();
      for (const d of drops) {
        ctx.globalAlpha = zt > 0 ? Math.max(0, Math.min(1, (d.y - zt) / 80)) : 1;
        drawCoin(d);
      }
      ctx.globalAlpha = 1;
      drawMark(px, fl);

      fx = fx.filter((f) => {
        f.life--; f.x += f.vx; f.y += f.vy; if (!f.ring) f.vy += 0.12;
        const a = f.life / f.max;
        ctx.globalAlpha = Math.max(0, a);
        if (f.ring) { ctx.strokeStyle = f.c; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(f.x, f.y, (1 - a) * 54, 0, 6.28); ctx.stroke(); }
        else { ctx.fillStyle = f.c; ctx.fillRect(f.x, f.y, 3, 3); }
        ctx.globalAlpha = 1;
        return f.life > 0;
      });

      if (visible && !reduce) raf = requestAnimationFrame(frame);
    };

    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      tx = Math.max(30, Math.min(W - 30, e.clientX - r.left));
      lastMove = performance.now();
      if (mode === "auto") start();
      else if (mode === "dead" && performance.now() - deadAt > 1400) start();
    };

    resize();
    for (let i = 0; i < 6; i++) add(zoneTop() + Math.random() * (floor() - zoneTop()) * 0.6);
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible) raf = requestAnimationFrame(frame);
    });
    io.observe(el);
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", move);
    if (reduce) frame();
    sync();
    return () => { cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); el.removeEventListener("pointermove", move); el.removeEventListener("pointerdown", move); };
  }, []);

  const status =
    hud.mode === "auto" ? (touch ? "Autopilot · drag sideways here to take over" : "Autopilot · move your cursor here to take over")
    : hud.mode === "play" ? (hud.crash ? "Market crash · find the gap" : "Live · dodge every falling stock")
    : (touch ? "Taken out · drag to go again" : "Taken out · move to go again");

  return (
    <div ref={wrap} className={s.rain2}>
      <canvas ref={ref} className={s.rainCanvas} aria-hidden />
      <div className={s.rainContent}>{children}</div>

      <div className={`${s.score} ${hud.mode === "dead" ? s.scoreDead : ""}`} aria-live="polite" data-score>
        <div className={`mono ${s.scoreBar}`}>
          <span>Market Dodge</span>
          <span className={hud.crash ? s.scoreCrash : ""}>{status}</span>
        </div>
        <div className={s.scoreCells}>
          <div className={s.cellMain}>
            <span className={`mono ${s.cellLabel}`}>Survived</span>
            <span className={s.scoreBig}>{hud.time.toFixed(1)}<small>s</small></span>
          </div>
          <div className={s.cell}>
            <span className={`mono ${s.cellLabel}`}>Best{hud.newBest && <b className={s.newBest}>new</b>}</span>
            <span className={s.cellVal}>{hud.best.toFixed(1)}s</span>
          </div>
          <div className={s.cell}>
            <span className={`mono ${s.cellLabel}`}>Dodged</span>
            <span className={s.cellVal}>{hud.dodged}</span>
          </div>
          <div className={s.cell}>
            <span className={`mono ${s.cellLabel}`}>Level</span>
            <span className={s.cellVal}>{hud.level}<small>/4</small></span>
          </div>
          <div className={s.cell}>
            <span className={`mono ${s.cellLabel}`}>Rank</span>
            <span className={s.cellVal}>{hud.rank || "Unranked"}</span>
          </div>
        </div>
        <figure key={hud.quote} className={s.scoreQuote}>
          {hud.by ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={`/logos/${hud.by}.svg`} alt="" className={s.quoteLogo} />
          ) : (
            <span className={s.quoteMark} aria-hidden>“</span>
          )}
          <div>
            <blockquote>{hud.quote}</blockquote>
            <figcaption className="mono">{hud.by ? `Taken out by ${hud.by}` : "Note from the creator"}</figcaption>
          </div>
        </figure>
      </div>
    </div>
  );
}
