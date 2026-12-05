"use client";

import { useState } from "react";

export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  const [hasImage, setHasImage] = useState(true);

  if (hasImage) {
    return (
      <div className="flex items-center justify-center">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/logo.png"
          alt="GROWSPHERE"
          className={size === "lg" ? "h-14 w-auto object-contain" : "h-10 w-auto object-contain"}
          onError={() => setHasImage(false)}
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
