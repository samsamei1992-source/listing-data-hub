import { Suspense } from "react";

import { AnnouncementsFeed } from "@/components/announcements-feed";

export default function AnnouncementsPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-4xl px-6 py-10 text-sm text-muted-foreground">Loading announcements…</div>
      }
    >
      <AnnouncementsFeed />
    </Suspense>
  );
}
