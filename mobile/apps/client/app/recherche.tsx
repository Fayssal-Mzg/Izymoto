import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { describeApiError } from "../src/api/errors";
import { clientApi } from "../src/api/instance";
import type { SavedPlace, Suggestion, TripPoint } from "../src/api/types";
import { Row } from "../src/components/Row";
import { SHORTCUTS, shortcutAction } from "../src/home/shortcuts";
import { useUserLocation } from "../src/home/useUserLocation";
import { draftReady, getDraft, setDraft } from "../src/trip/draft";
import { ensureRef, resolveDevicePoint, usePlaceSearch, useRecents } from "../src/trip/hooks";
import { Body, ErrorText, Field, Heading, Screen, Title } from "../src/ui";

type FieldName = "depart" | "arrivee";

// Recherche d'adresse (M4c) : départ prérempli par la position, destination, autocomplétion par le serveur (clé
// Google jamais dans l'appli), lieux enregistrés, raccourcis, dernières adresses. Quand départ et arrivée sont
// connus, passage à la proposition. Aucun prix ici. Le paramètre `auto` n'est qu'un indicateur : ouvrir l'écran
// ne commande rien et ne contient aucune adresse (les adresses viennent du brouillon en mémoire).
export default function Recherche() {
  const router = useRouter();
  const params = useLocalSearchParams<{ auto?: string }>();
  const auto = params.auto === "1";
  const { position } = useUserLocation();
  const { recents, add } = useRecents();
  const initial = getDraft();
  const [departText, setDepartText] = useState(initial.depart ? (initial.depart.name ?? initial.depart.address) : "");
  const [arriveeText, setArriveeText] = useState(initial.arrivee ? (initial.arrivee.name ?? initial.arrivee.address) : "");
  const [active, setActive] = useState<FieldName>(initial.arrivee ? "depart" : "arrivee");
  const [saved, setSaved] = useState<SavedPlace[]>([]);
  const [deviceMessage, setDeviceMessage] = useState<string | null>(null);
  const deviceFailed = deviceMessage !== null;
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const advanced = useRef(false);

  const text = active === "depart" ? departText : arriveeText;
  const selected = active === "depart" ? getDraft().depart : getDraft().arrivee;
  const isSelectedText = selected !== null && (selected.name ?? selected.address) === text;
  const search = usePlaceSearch(isSelectedText ? "" : text, position ? { lat: position.latitude, lng: position.longitude } : null);

  const goToProposal = useCallback(() => {
    if (advanced.current) return;
    advanced.current = true;
    if (auto) router.replace("/proposition");
    else router.push("/proposition");
  }, [auto, router]);

  // Départ = position de l'appareil (adresse lue sur l'appareil), si le départ n'est pas déjà choisi.
  useEffect(() => {
    if (getDraft().depart || !position) return;
    let cancelled = false;
    void resolveDevicePoint(position).then(({ point, message }) => {
      if (cancelled) return;
      if (!point) {
        setDeviceMessage(message);
        return;
      }
      if (getDraft().depart) return;
      setDraft({ depart: point });
      setDepartText(point.name ?? point.address);
      if (auto && draftReady(getDraft())) goToProposal();
    });
    return () => {
      cancelled = true;
    };
  }, [position, auto, goToProposal]);

  // Arrivée déjà connue (raccourci) et départ déjà prêt : directement la proposition.
  useEffect(() => {
    if (auto && draftReady(getDraft())) goToProposal();
  }, [auto, goToProposal]);

  useEffect(() => {
    void clientApi.savedPlaces().then(setSaved).catch(() => undefined);
  }, []);

  // `remember` : les lieux enregistrés ne sont pas copiés dans les dernières adresses.
  const choose = (point: TripPoint, field: FieldName = active, remember = true) => {
    advanced.current = false;
    setError(null);
    if (field === "depart") {
      setDraft({ depart: point });
      setDepartText(point.name ?? point.address);
    } else {
      setDraft({ arrivee: point });
      setArriveeText(point.name ?? point.address);
    }
    if (remember) add(point);
    if (draftReady(getDraft())) goToProposal();
    else setActive(field === "depart" ? "arrivee" : "depart");
  };

  // Ancien enregistrement sans référence : rejoué par la recherche d'adresse, ou ignoré proprement s'il est introuvable.
  const chooseStored = async (point: TripPoint, remember: boolean) => {
    if (picking) return;
    if (point.ref) {
      choose(point, undefined, remember);
      return;
    }
    setPicking(true);
    setError(null);
    try {
      const resolved = await ensureRef(point);
      if (resolved) choose(resolved, undefined, remember);
      else setError("Adresse introuvable. Cherchez-la de nouveau.");
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setPicking(false);
    }
  };

  const chooseSuggestion = async (suggestion: Suggestion) => {
    setPicking(true);
    setError(null);
    try {
      choose(await search.pick(suggestion));
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setPicking(false);
    }
  };

  const typing = !isSelectedText && text.trim().length >= 2;
  const showPlaces = SHORTCUTS.filter((s) => s.kind === "place");

  return (
    <Screen>
      <Title>Où allez-vous ?</Title>
      <View style={{ gap: 12 }}>
        <Field
          label="Départ"
          placeholder={deviceFailed ? "Saisissez votre départ" : "Ma position"}
          value={departText}
          onFocus={() => setActive("depart")}
          onChangeText={(value) => {
            setDepartText(value);
            if (getDraft().depart) setDraft({ depart: null });
          }}
          autoCorrect={false}
        />
        <Field
          label="Destination"
          placeholder="Adresse, gare, aéroport"
          value={arriveeText}
          autoFocus={!initial.arrivee}
          onFocus={() => setActive("arrivee")}
          onChangeText={(value) => {
            setArriveeText(value);
            if (getDraft().arrivee) setDraft({ arrivee: null });
          }}
          autoCorrect={false}
        />
      </View>
      {deviceMessage ? <Body muted>{deviceMessage}</Body> : null}
      <ErrorText>{error ?? search.error}</ErrorText>
      {typing ? (
        <View>
          {search.suggestions.map((s) => (
            <Row key={s.placeId} title={s.primaryText} subtitle={s.secondaryText} onPress={() => !picking && void chooseSuggestion(s)} />
          ))}
          {!search.loading && !search.error && search.suggestions.length === 0 ? <Body muted>Aucune adresse trouvée.</Body> : null}
        </View>
      ) : (
        <View style={{ gap: 4 }}>
          {saved.length > 0 ? <Heading>Lieux enregistrés</Heading> : null}
          {saved.map((p) => (
            <Row key={p.id} title={p.label} subtitle={p.address} onPress={() => void chooseStored({ address: p.address, lat: p.lat, lng: p.lng, name: p.label }, false)} />
          ))}
          <Heading>Aéroports et gares</Heading>
          {showPlaces.map((s) => {
            const action = shortcutAction(s);
            if (action.type !== "search") return null;
            const { destination } = action;
            return <Row key={s.id} title={destination.name} onPress={() => choose({ address: destination.address, lat: destination.lat, lng: destination.lng, name: destination.name, ref: destination.ref })} />;
          })}
          {recents.length > 0 ? <Heading>Dernières adresses</Heading> : null}
          {recents.map((p) => (
            <Row key={p.address} title={p.name ?? p.address} subtitle={p.name ? p.address : undefined} onPress={() => void chooseStored(p, true)} />
          ))}
        </View>
      )}
    </Screen>
  );
}
