"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

type T = { id: number; title: string; body?: string; href?: string; link?: string };

let seq = 0;
const subs = new Set<(t: T) => void>();

/** Show a success toast. Needs a <Toaster /> mounted somewhere on the page. */
export function toast(t: Omit<T, "id">) {
  const item = { ...t, id: ++seq };
  subs.forEach((f) => f(item));
}

export function Toaster() {
  const [items, setItems] = useState<T[]>([]);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const f = (t: T) => {
      setItems((xs) => [...xs, t]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), 5000);
    };
    subs.add(f);
    return () => void subs.delete(f);
  }, []);

  if (!mounted) return null;
  return createPortal(
    <div className="toasts" role="status" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className="toast">
          <span className="toast-dot" aria-hidden />
          <div className="toast-txt">
            <strong>{t.title}</strong>
            {t.body && <span>{t.body}</span>}
            {t.href && (
              <a href={t.href} target="_blank" rel="noreferrer">
                {t.link ?? "View"}
              </a>
            )}
          </div>
          <button
            type="button"
            className="toast-x"
            aria-label="Dismiss"
            onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}
          >
            ×
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
