import { Suspense } from "react";

import { AlphaChecklist } from "@/components/alpha-checklist";

export default function AlphaPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1600px] px-6 py-10 text-sm text-muted-foreground">Loading the checklist…</div>
      }
    >
      <AlphaChecklist />
    </Suspense>
  );
}
