/** Bounded mark: a square coin held inside a boundary bracket. */
export function Logo({ size = 34 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true" shapeRendering="crispEdges" style={{ flex: "none" }}>
      <rect width="40" height="40" fill="#067a46" />
      <path d="M8 8h10v4h-6v16h6v4H8zM32 8H22v4h6v16h-6v4h10z" fill="#fff" />
      <rect x="16" y="16" width="8" height="8" fill="#fff" />
    </svg>
  );
}

export function Brand({ sub = "Agent spending vault" }: { sub?: string }) {
  return (
    <>
      <Logo />
      <span>
        <strong>Bounded</strong>
        <small>{sub}</small>
      </span>
    </>
  );
}
