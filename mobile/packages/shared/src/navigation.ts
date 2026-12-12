// Itinéraire vers le client (lot M3) : liens universels Waze et Google Maps. Fonctions pures.
// Les réservations ne stockent que l'adresse texte (pas de coordonnées) : la navigation part
// d'une adresse encodée. Ouvrir ces liens est une action explicite du chauffeur (bouton).

const ADDRESS_MAX = 300;

// Adresse nettoyée (caractères de contrôle retirés, espaces réduits) ; null si vide ou trop longue.
// Retire les demi-substituts UTF-16 isolés (encodeURIComponent lèverait une URIError).
function stripLoneSurrogates(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += text[i]! + text[i + 1]!;
        i += 1;
      }
    } else if (code < 0xdc00 || code > 0xdfff) {
      out += text[i]!;
    }
  }
  return out;
}

export function cleanAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const value = stripLoneSurrogates(raw).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return value.length > 0 && value.length <= ADDRESS_MAX ? value : null;
}

export function wazeUrl(address: unknown): string | null {
  const value = cleanAddress(address);
  return value ? `https://waze.com/ul?q=${encodeURIComponent(value)}&navigate=yes` : null;
}

export function googleMapsUrl(address: unknown): string | null {
  const value = cleanAddress(address);
  return value ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(value)}&travelmode=driving` : null;
}

// Destination selon l'avancement : le départ tant que la course n'est pas démarrée, l'arrivée ensuite.
export function navigationTarget(
  ride: { status: string; depart: string; arrivee: string }
): { label: "Départ" | "Arrivée"; address: string } | null {
  const pick =
    ride.status === "assigned"
      ? { label: "Départ" as const, raw: ride.depart }
      : ride.status === "in_progress"
        ? { label: "Arrivée" as const, raw: ride.arrivee }
        : null;
  if (!pick) return null;
  const address = cleanAddress(pick.raw);
  return address ? { label: pick.label, address } : null;
}
