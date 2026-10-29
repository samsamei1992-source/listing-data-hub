"use client";

import { useState } from "react";

import { initials } from "@/lib/board-view";

export function TokenMark({
  token,
  logoPart,
  size = "md",
}: {
  token: string;
  logoPart?: "png" | "svg" | null;
  size?: "sm" | "md";
}) {
  const [failed, setFailed] = useState(false);
  const src = logoPart && !failed ? `/api/logos/asset/${encodeURIComponent(token)}?part=${logoPart}` : null;
  const box = size === "sm" ? "size-5 text-[9px]" : "size-9 text-[11px]";
  return (
    <span
      className={`relative grid ${box} shrink-0 place-items-center overflow-hidden rounded-full border bg-muted font-medium tracking-wide text-muted-foreground`}
      aria-hidden
    >
      {src ? (
        // Logos are stored bytes, not a remote optimizer host.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        initials(token)
      )}
    </span>
  );
}
