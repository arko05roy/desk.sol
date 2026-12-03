import Link from "next/link";

export const metadata = { title: "Terms of Service · desk.sol" };

// DRAFT: placeholder structure. Have counsel write the real text before launch.
export default function Terms() {
  return (
    <main className="legal">
      <Link href="/">← desk.sol</Link>
      <h1>Terms of Service</h1>
      <p className="muted">Draft. Last updated 3 December 2026.</p>
      <p>This page is a draft and is not yet in effect. The final text will be published before desk.sol opens to traders.</p>
    </main>
  );
}
