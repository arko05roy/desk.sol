/** The door mark: a block with a doorway cut out of the lower right. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M2 2h20v20h-6.5V9h-5v13H2z" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="wordmark">
      <Mark />
      <span>
        desk<span className="dot">.</span>sol
      </span>
    </span>
  );
}
