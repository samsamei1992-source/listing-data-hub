import { Suspense } from "react";

import { TokenDetail } from "@/components/token-detail";

export default function TokenPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-4xl px-6 py-10 text-sm text-muted-foreground">Loading token…</div>
      }
    >
      <TokenDetail />
    </Suspense>
  );
}
