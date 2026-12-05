"use client";

import Link from "next/link";

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="awrap">
      <div className="state-big" role="alert">
        <h1>Something broke on this screen.</h1>
        <p>Your trades are safe: they live in your wallet and settle on Solana whether this page works or not.</p>
        <div className="row-btns">
          <button type="button" className="abtn" onClick={reset}>
            Try again
          </button>
          <Link className="abtn abtn-line" href="/app">
            Back to this week
          </Link>
        </div>
      </div>
    </div>
  );
}
