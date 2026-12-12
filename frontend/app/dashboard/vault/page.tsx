"use client";

import dynamic from "next/dynamic";

// The wallet and transaction code only runs in the browser.
const MyVault = dynamic(() => import("@/components/app/MyVault"), {
  ssr: false,
  loading: () => <div className="card empty">Loading wallet tools…</div>,
});

export default function Page() {
  return <MyVault />;
}
