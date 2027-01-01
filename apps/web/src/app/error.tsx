"use client";

import React from "react";
import { Card, CardFooter, CardMeta } from "@/components/glaze/ui/card";
import { Panel } from "@/components/glaze/ui/panel";
import { Button } from "@/components/glaze/ui/button";
import { Status } from "@/components/glaze/ui/status";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const handleHardReload = async () => {
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch {
      // ignore
    }
    window.location.reload();
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md items-center justify-center px-4 py-12">
      <Card className="w-full">
        <Panel className="flex flex-col gap-3 p-5">
          <Status status="warn" size="sm">
            Client session updated
          </Status>
          <h1 className="type-heading text-text-1">A fresh version of Chirplet is available</h1>
          <p className="type-body-sm text-text-2">
            {error?.message || "A cached client bundle was out of date. Reload to sync the latest build."}
          </p>
        </Panel>
        <CardFooter>
          <CardMeta>Safe reload</CardMeta>
          <Button variant="secondary" size="sm" onClick={() => reset()}>
            Retry view
          </Button>
          <Button variant="primary" size="sm" onClick={handleHardReload}>
            Reload latest build
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
