"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Relit la page toutes les 30 s (position et heure d'arrivée mises à jour par le serveur).
export default function AutoRefresh({ seconds = 30 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
