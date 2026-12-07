"use client";
import Link from "next/link";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { MarketDodge } from "./MarketDodge";
import { OfflineScroll } from "./OfflineScroll";
import { SmoothScroll } from "@/components/SmoothScroll";
import s from "./offline.module.css";

const ADDRESS = "8Xm6BSpZXmoz3pJQYjy1aYEqU8UkA78DfD7id5yaD9ux";
const DEMO = "vBj-vHHgRYc";
const TECH = "yJZEmZ1S4ug";

const STOCKS = [
  "NVDA",
  "AAPL",
  "TSLA",
  "MSFT",
  "META",
  "GOOGL",
  "AMZN",
  "NFLX",
  "COIN",
  "HOOD",
  "PLTR",
  "AMD",
];

/* ---------- Coin rain (stock logos falling with gravity) ---------- */
type Coin = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vr: number;
  sym: string;
};

function useCoinRain() {
  const [coins, setCoins] = useState<Coin[]>([]);
  const raf = useRef(0);
  const live = useRef<Coin[]>([]);
  const spawn = useCallback((n: number) => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const W = innerWidth;
    for (let i = 0; i < n; i++)
      live.current.push({
        id: Math.random(),
        x: Math.random() * W,
        y: -60 - Math.random() * 400,
        vx: (Math.random() - 0.5) * 3,
        vy: Math.random() * 2,
        r: 0,
        rot: Math.random() * 360,
        vr: (Math.random() - 0.5) * 12,
        sym: STOCKS[(Math.random() * STOCKS.length) | 0],
      });
    cancelAnimationFrame(raf.current);
    let frames = 0;
    const step = () => {
      const H = innerHeight - 44;
      for (const c of live.current) {
        c.vy += 0.45;
        c.x += c.vx;
        c.y += c.vy;
        c.rot += c.vr;
        if (c.y > H) {
          c.y = H;
          c.vy *= -0.45;
          c.vx *= 0.8;
          c.vr *= 0.7;
        }
      }
      frames++;
      if (frames > 240) live.current = live.current.filter((c) => (c.r += 0.04) < 1);
      setCoins([...live.current]);
      if (live.current.length) raf.current = requestAnimationFrame(step);
    };
    step();
  }, []);
  return { coins, spawn };
}

/* ---------- Hover jokes ---------- */
type Row = [label: string, value: string, tone?: "live" | "down" | "meh"];
type JokeProps = { word: string; label: string; body: string; rows?: Row[]; foot: string };

const JOKES: Record<string, JokeProps> = {
  render: {
    word: "Render",
    label: "But isn’t it on-chain?",
    body: "It is. The program on Solana never went down. Render only ran the API and the price relayer, which is the part that tells the blockchain what things cost.",
    rows: [
      ["Solana program", "live", "live"],
      ["Render backend", "asleep", "down"],
      ["Decentralization", "100%", "live"],
      ["Uptime", "depends on one wallet", "meh"],
    ],
    foot: "Trustless. Serverless. Moneyless.",
  },
  broke: {
    word: "broke",
    label: "How broke, exactly?",
    body: "Broke enough that this page is the most expensive part of the project, and it’s free.",
    rows: [
      ["SOL balance", "0.0003", "down"],
      ["Devnet SOL", "infinite, worthless", "meh"],
      ["Ramen inventory", "2 packs", "meh"],
      ["Render invoice", "$7.00", "down"],
    ],
    foot: "The address is right below. No pressure. Some pressure.",
  },
  hours: {
    word: "free hours",
    label: "Where did they go?",
    body: "Render gives you 750 free hours a month. A price relayer that never sleeps uses all of them, then asks for more.",
    rows: [
      ["Included", "750 h", "meh"],
      ["Used", "750 h", "down"],
      ["Left", "0 h", "down"],
    ],
    foot: "The relayer is fine. It’s just napping, like a real trader.",
  },
};

/** Curly hand-drawn path from (x0,y0) (the note) to (x1,y1) (the word), with one loop in the middle. */
function curl(x0: number, y0: number, x1: number, y1: number, loop = true) {
  const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, sx = Math.sign(x1 - x0) || -1;
  const r = 13;
  if (!loop) {
    // single swoop (tight vertical space): bow out sideways, come in from below
    const line = `M ${x0} ${y0} C ${x0 + sx * 6} ${y0 - 30}, ${x1 - sx * 40} ${y1 + 34}, ${x1} ${y1}`;
    const tx = x1 - (x1 - sx * 40), ty = y1 - (y1 + 34);
    return { line, head: headAt(x1, y1, tx, ty) };
  }
  const line = [
    `M ${x0} ${y0}`,
    `C ${x0 + sx * 18} ${y0 + 14}, ${mx - sx * 26} ${my + 22}, ${mx} ${my + r}`,
    `C ${mx + sx * 20} ${my + r - 2}, ${mx + sx * 18} ${my - r - 4}, ${mx} ${my - r}`,
    `C ${mx - sx * 16} ${my - r + 2}, ${mx - sx * 14} ${my + 8}, ${mx + sx * 6} ${my + 4}`,
    `C ${mx + sx * 30} ${my}, ${x1 - sx * 26} ${y1 + 16}, ${x1} ${y1}`,
  ].join(" ");
  return { line, head: headAt(x1, y1, sx * 26, -16) };
}
/** Arrowhead at (x, y) for a curve arriving with tangent (tx, ty). */
function headAt(x: number, y: number, tx: number, ty: number) {
  const len = Math.hypot(tx, ty) || 1, ux = tx / len, uy = ty / len, L = 10;
  const rot = (a: number) => [ux * Math.cos(a) - uy * Math.sin(a), ux * Math.sin(a) + uy * Math.cos(a)];
  const [ax, ay] = rot(Math.PI - 0.5), [bx, by] = rot(Math.PI + 0.5);
  return `M ${x + ax * L} ${y + ay * L} L ${x} ${y} L ${x + bx * L} ${y + by * L}`;
}

type Place = { left: number; top: number; from: [number, number]; to: [number, number]; loop: boolean; ready: boolean };
const noop = () => () => {};

function Joke({ id }: { id: keyof typeof JOKES }) {
  const j = JOKES[id];
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place>({ left: 0, top: 0, from: [0, 0], to: [0, 0], loop: true, ready: false });
  const wordRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLSpanElement>(null);
  const close = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const touch = useSyncExternalStore(noop, () => matchMedia("(hover: none)").matches, () => false);

  const layout = () => {
    const r = wordRef.current?.getBoundingClientRect();
    const pop = popRef.current;
    if (!r || !pop) return;
    const vw = innerWidth, vh = innerHeight, w = pop.offsetWidth, h = pop.offsetHeight, NAV = 76, GAP = 56;
    if (r.right + GAP + w <= vw - 16) {
      // top-right of the word; arrow from the note's bottom-left to the word's right edge
      const left = r.right + GAP;
      const top = Math.max(NAV, Math.min(vh - h - 16, r.top - h + r.height * 0.6));
      setPlace({ left, top, from: [left + 18, Math.min(top + h - 14, r.top + r.height * 0.5 + 60)], to: [r.right + 6, r.top + r.height * 0.45], loop: true, ready: true });
    } else {
      // no room on the right (phones): open below
      const left = Math.max(16, Math.min(vw - 16 - w, r.left + r.width / 2 - 40));
      const top = Math.max(NAV, Math.min(vh - h - 16, r.bottom + 58));
      const wx = r.left + r.width / 2;
      // start on the note's top edge, offset sideways toward the roomier side
      const fx = Math.max(left + 24, Math.min(left + w - 24, wx + (wx < vw / 2 ? 56 : -56)));
      setPlace({ left, top, from: [fx, top - 4], to: [wx, r.bottom + 4], loop: false, ready: true });
    }
  };

  useLayoutEffect(() => { if (open) layout(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!wordRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const shut = () => setOpen(false);
    const other = (e: Event) => { if ((e as CustomEvent).detail !== id) setOpen(false); };
    addEventListener("joke-open", other);
    addEventListener("keydown", esc);
    addEventListener("pointerdown", away);
    addEventListener("scroll", shut, { passive: true });
    addEventListener("resize", shut);
    return () => { removeEventListener("joke-open", other); removeEventListener("keydown", esc); removeEventListener("pointerdown", away); removeEventListener("scroll", shut); removeEventListener("resize", shut); };
  }, [open, id]);

  const show = () => {
    clearTimeout(close.current);
    if (open) return;
    setHost(wordRef.current?.closest("main") ?? null);
    dispatchEvent(new CustomEvent("joke-open", { detail: id }));
    setPlace((p) => ({ ...p, ready: false }));
    setOpen(true);
  };
  const hide = () => { clearTimeout(close.current); close.current = setTimeout(() => setOpen(false), 320); };
  const popId = `joke-${id}`;
  const arrow = place.ready ? curl(place.from[0], place.from[1], place.to[0], place.to[1], place.loop) : null;

  return (
    <span className={s.joke} onMouseEnter={touch ? undefined : show} onMouseLeave={touch ? undefined : hide}>
      <button ref={wordRef} type="button" className={s.jokeWord} aria-expanded={open} aria-controls={popId}
        onClick={() => (open ? setOpen(false) : show())} onFocus={touch ? undefined : show} onBlur={touch ? undefined : hide}>
        {j.word}
        <span className={s.jokeQ} aria-hidden>?</span>
      </button>
      {open && host && createPortal(
        <>
          {arrow && (
            <svg className={s.jokeCurl} aria-hidden>
              <path pathLength={1} className={s.curlLine} d={arrow.line} />
              <path pathLength={1} className={s.curlHead} d={arrow.head} />
            </svg>
          )}
          <span
            ref={popRef}
            id={popId}
            role="dialog"
            aria-label={j.label}
            className={s.jokePop}
            style={{ left: place.left, top: place.top, visibility: place.ready ? "visible" : "hidden" }}
            onMouseEnter={touch ? undefined : show}
            onMouseLeave={touch ? undefined : hide}
          >
            <span className={`mono ${s.jokeHead}`}>
              <span>{j.label}</span>
              <span className={s.jokeTag}>FAQ</span>
            </span>
            <span className={s.jokeBody}>{j.body}</span>
            {j.rows && (
              <span className={s.jokeRows}>
                {j.rows.map(([k, v, tone]) => (
                  <span key={k} className={s.jokeRow}>
                    <span className={`mono ${s.jokeKey}`}>{k}</span>
                    <span className={`${s.jokeVal} ${tone === "live" ? s.toneLive : tone === "down" ? s.toneDown : ""}`}>{v}</span>
                  </span>
                ))}
              </span>
            )}
            <span className={`mono ${s.jokeFoot}`}>{j.foot}</span>
          </span>
        </>,
        host,
      )}
    </span>
  );
}

/* ---------- Page ---------- */
export function Offline() {
  const [toast, setToast] = useState("");
  const [playing, setPlaying] = useState(false);
  const { coins, spawn } = useCoinRain();

  const copy = async (label = "Address copied. The server felt that.") => {
    try {
      await navigator.clipboard.writeText(ADDRESS);
    } catch {}
    setToast(label);
    spawn(18);
    setTimeout(() => setToast(""), 2400);
  };

  useEffect(() => {
    if (!playing) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setPlaying(false);
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [playing]);

  return (
    <main className={s.page}>
      <SmoothScroll />
      <OfflineScroll />
      <header className={s.bar}>
        <Link href="/" className={s.brand}>
          <span className={s.mark} aria-hidden /> desk.sol
        </Link>
        <span className={`mono ${s.status}`}>
          <span className={s.dot} /> backend: asleep
        </span>
        <Link href="/" className="btn btn-sm btn-paper">
          Back to site
        </Link>
      </header>

      {/* Hero: the TV in the flowers */}
      <section className={s.hero} data-hero>
        <div data-hero-copy>
          <div className={s.heroCopy}>
            <p className={`mono ${s.label}`}>Error 402 · Payment required (for real)</p>
            <h1 className={s.h1}>The app is asleep because its creator is <Joke id="broke" />.</h1>
            <p className={s.lede}>
              desk.sol ran on <Joke id="render" />’s free plan, and the <Joke id="hours" /> ran out. The
              servers are off, but the TV still works.
            </p>
            <div className={s.addr}>
              <span className={`mono ${s.addrLabel}`}>
                Want it live? Send SOL, USDC or any Solana token
              </span>
              <div className={s.addrRow}>
                <code className={`mono ${s.addrText}`}>{ADDRESS}</code>
                <button
                  type="button"
                  className={s.addrCopy}
                  onClick={() => copy()}
                  aria-label="Copy SOL address"
                >
                  Copy
                </button>
              </div>
              <a
                className={`mono ${s.addrWallet}`}
                href={`solana:${ADDRESS}?label=desk.sol`}
                onClick={() => spawn(18)}
              >
                Open in wallet →
              </a>
            </div>
          </div>
        </div>
        <div data-hero-tv>
          <button
            type="button"
            className={s.tv}
            onClick={() => setPlaying(true)}
            aria-label="Play the desk.sol demo video"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/monitor-meadow.jpg" alt="" className={s.tvImg} />
            <span className={s.tvBrand} aria-hidden />
            <span className={s.tvScreen}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`https://i.ytimg.com/vi/${DEMO}/hqdefault.jpg`}
                alt=""
                className={s.thumb}
              />
              <span className={s.scan} aria-hidden />
              <span className={`mono ${s.power}`}>▶ watch the demo</span>
            </span>
          </button>
        </div>
      </section>

      {/* Tech flow, with Market Dodge falling through the whole section */}
      <section className={s.play}>
        <MarketDodge>
          <div className={s.techHead} data-tech-head>
            <p className={`mono ${s.label}`}>The tech flow</p>
            <h2 className={s.h2}>How it works, explained by someone who can’t afford to run it.</h2>
            <p className={s.lede}>
              While you watch, the market is falling on your head. Move your cursor into this
              section and dodge it.
            </p>
          </div>
          <div className={s.techFrame} data-tech-frame>
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${TECH}?rel=0`}
              title="desk.sol tech flow"
              loading="lazy"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
        </MarketDodge>
      </section>

      <footer className={`${s.wrap} ${s.foot}`}>
        <span>desk.sol · Wall Street’s trading desk, in your wallet. Currently napping.</span>
        <span>
          <Link href="/terms">Terms</Link> · <Link href="/privacy">Privacy</Link>
        </span>
      </footer>

      {/* overlays */}
      <div className={s.rain} aria-hidden>
        {coins.map((c) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            key={c.id}
            src={`/logos/${c.sym}.svg`}
            alt=""
            className={s.coin}
            style={{
              transform: `translate(${c.x}px, ${c.y}px) rotate(${c.rot}deg)`,
              opacity: 1 - c.r,
            }}
          />
        ))}
      </div>
      {playing && (
        <div
          className={s.modal}
          role="dialog"
          aria-modal="true"
          aria-label="desk.sol demo"
          onClick={() => setPlaying(false)}
        >
          <div className={s.modalTv} onClick={(e) => e.stopPropagation()}>
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${DEMO}?autoplay=1&rel=0`}
              title="desk.sol demo"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>
          <button
            type="button"
            className={`btn btn-sm btn-paper ${s.close}`}
            onClick={() => setPlaying(false)}
          >
            Turn off TV
          </button>
        </div>
      )}
      <div className={`${s.toast} ${toast ? s.toastOn : ""}`} role="status">
        {toast}
      </div>
    </main>
  );
}
