"use client";

import dynamic from "next/dynamic";

// Wallet code only runs in the browser.
const Merchant = dynamic(() => import("@/components/app/Merchant"), {
  ssr: false,
  loading: () => <div className="card empty">Loading…</div>,
});

export default function Page() {
  return <Merchant />;
}
