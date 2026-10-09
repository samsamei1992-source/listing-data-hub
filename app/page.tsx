import { Suspense } from "react";

import { Board } from "@/components/board";

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-[1600px] px-6 py-10 text-sm text-muted-foreground">
          Loading the book…
        </div>
      }
    >
      <Board />
    </Suspense>
  );
}
