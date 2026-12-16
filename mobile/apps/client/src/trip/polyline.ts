// Décodage d'une polyligne encodée Google (précision 5). Fonction pure : l'itinéraire vient du serveur
// (champ `route.polyline`) et n'est jamais recalculé dans l'appli. Entrée invalide ou trop longue : liste vide.

export type LatLng = { latitude: number; longitude: number };

const MAX_LENGTH = 200_000;

export function decodePolyline(encoded: string, precision = 5): LatLng[] {
  if (typeof encoded !== "string" || encoded.length === 0 || encoded.length > MAX_LENGTH) return [];
  const factor = 10 ** precision;
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  const readValue = (): number | null => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) return null;
      byte = encoded.charCodeAt(index++) - 63;
      if (byte < 0 || byte > 63) return null;
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (shift > 35) return null;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };

  while (index < encoded.length) {
    const dLat = readValue();
    const dLng = dLat === null ? null : readValue();
    if (dLat === null || dLng === null) return [];
    lat += dLat;
    lng += dLng;
    const point = { latitude: lat / factor, longitude: lng / factor };
    if (Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180) return [];
    points.push(point);
  }
  return points;
}
