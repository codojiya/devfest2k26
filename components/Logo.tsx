"use client";

import { useState } from "react";

export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  const [src, setSrc] = useState<"/logo.png" | "/logo.svg" | null>("/logo.png");

  if (src) {
    return (
      <div className="flex items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src}
          alt="GROWSPHERE"
          loading="eager"
          decoding="async"
          className={
            size === "lg"
              ? "h-16 sm:h-20 w-auto object-contain"
              : "h-11 sm:h-12 w-auto object-contain"
          }
          onError={() => {
            setSrc((prev) => (prev === "/logo.png" ? "/logo.svg" : null));
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={`font-black tracking-widest text-white drop-shadow-sm select-none text-center ${
        size === "lg" ? "text-3xl sm:text-4xl" : "text-xl sm:text-2xl"
      }`}
    >
      GROWSPHERE
    </div>
  );
}
