"use client";

import { useEffect, useState } from "react";

/** Time left until the daily cap resets (00:00 UTC). */
export function ResetIn() {
  const [left, setLeft] = useState("–");
  useEffect(() => {
    const tick = () => {
      const s = Math.ceil((86_400_000 - (Date.now() % 86_400_000)) / 1000);
      const two = (n: number) => String(n).padStart(2, "0");
      setLeft(`${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);
  return <span className="mono">{left}</span>;
}

export function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      onClick={async () => {
        await navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied ✓" : "Copy"}
    </button>
  );
}
