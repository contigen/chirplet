"use client";

import { useEffect, useState } from "react";

export function useOfflineServiceWorker() {
  const [swReady, setSwReady] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;

    let active = true;
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        if (reg.active && active) {
          setSwReady(true);
        }
        return navigator.serviceWorker.ready;
      })
      .then(() => {
        if (active) setSwReady(true);
      })
      .catch(() => {
        // SW unsupported or blocked in private context
      });

    return () => {
      active = false;
    };
  }, []);

  return swReady;
}
