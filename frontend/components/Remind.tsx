"use client";

import { useState } from "react";

// TODO: wire to a real list (no backend yet). Stores locally so the button is never dead.
export function Remind() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const email = String(new FormData(e.currentTarget).get("email") ?? "").trim();
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setError("That email doesn't look right. Check it and try again.");
      return;
    }
    localStorage.setItem("desk.remind", email);
    setError("");
    setDone(true);
  }

  if (done)
    return <p className="remind-done">You&rsquo;re on the list. We&rsquo;ll write when trading opens.</p>;

  return (
    <form className="remind" onSubmit={submit} noValidate>
      <label htmlFor="email" className="sr-only">Email</label>
      <input id="email" name="email" type="email" placeholder="you@email.com" autoComplete="email" />
      <button className="btn btn-paper" type="submit">Get early access</button>
      {error && <p className="remind-error" role="alert">{error}</p>}
    </form>
  );
}
