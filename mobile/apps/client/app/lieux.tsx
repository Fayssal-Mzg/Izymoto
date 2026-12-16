import { useCallback, useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { describeApiError } from "../src/api/errors";
import { clientApi } from "../src/api/instance";
import type { SavedPlace, SavedPlaceKind, TripPoint } from "../src/api/types";
import { Row } from "../src/components/Row";
import { Segmented } from "../src/components/Segmented";
import { cleanText } from "../src/text";
import { usePlaceSearch } from "../src/trip/hooks";
import { Body, Button, Card, ErrorText, Field, Heading, Loading, Screen, Title } from "../src/ui";

const KIND_LABEL: Record<SavedPlaceKind, string> = { home: "Domicile", work: "Travail", other: "Autre" };

// Lieux enregistrés : Domicile, Travail, autres (API Client v1 §7). Le serveur applique la règle « un seul
// Domicile, un seul Travail » et la limite ; l'appli affiche et envoie, sans stocker.
export default function Lieux() {
  const [places, setPlaces] = useState<SavedPlace[] | null>(null);
  const [max, setMax] = useState(20);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState<SavedPlaceKind>("home");
  const [label, setLabel] = useState("");
  const [query, setQuery] = useState("");
  const [point, setPoint] = useState<TripPoint | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const search = usePlaceSearch(point ? "" : query, null);

  const load = useCallback(async () => {
    try {
      setPlaces(await clientApi.savedPlaces());
      setError(null);
    } catch (e) {
      setPlaces([]);
      setError(describeApiError(e));
    }
  }, []);

  useEffect(() => {
    void load();
    void clientApi.savedPlacesMax().then(setMax).catch(() => undefined);
  }, [load]);

  const reset = () => {
    setAdding(false);
    setKind("home");
    setLabel("");
    setQuery("");
    setPoint(null);
  };

  const save = async () => {
    if (!point || places === null) return;
    // Contrôles locaux avant l'envoi (le serveur reste juge) : limite, et doublon d'adresse pour « Autre ».
    const replaces = kind !== "other" && places.some((p) => p.kind === kind);
    if (!replaces && places.length >= max) {
      setError("Vous avez atteint le nombre maximal de lieux enregistrés.");
      return;
    }
    if (kind === "other" && places.some((p) => p.kind === "other" && p.address.trim().toLowerCase() === point.address.trim().toLowerCase())) {
      setError("Ce lieu est déjà enregistré.");
      return;
    }
    const finalLabel = kind === "other" ? label.trim() : KIND_LABEL[kind];
    if (!finalLabel) {
      setError("Donnez un nom à ce lieu.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await clientApi.saveSavedPlace({ kind, label: finalLabel.slice(0, 40), point });
      reset();
      await load();
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  };

  // Renommer (« Autre » seulement : Domicile et Travail gardent leur nom). Le serveur reçoit le lieu tel qu'il l'a donné.
  const rename = async () => {
    if (!editing || busy) return;
    const place = places?.find((p) => p.id === editing.id);
    const label = editing.label.trim().slice(0, 40);
    if (!place || place.kind !== "other") return;
    if (!label) {
      setError("Donnez un nom à ce lieu.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await clientApi.renameSavedPlace(place, label);
      setEditing(null);
      await load();
    } catch (e) {
      setError(describeApiError(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = (place: SavedPlace) =>
    Alert.alert(`Supprimer « ${place.label} » ?`, undefined, [
      { text: "Annuler", style: "cancel" },
      {
        text: "Supprimer",
        style: "destructive",
        onPress: () =>
          void clientApi
            .deleteSavedPlace(place.id)
            .then(load)
            .catch((e: unknown) => setError(describeApiError(e))),
      },
    ]);

  if (places === null) return <Loading />;

  return (
    <Screen>
      <Title>Lieux</Title>
      <ErrorText>{error}</ErrorText>
      {places.length === 0 && !adding ? <Body muted>Aucun lieu enregistré. Ajoutez votre domicile ou votre travail pour commander en un geste.</Body> : null}
      {places.map((p) => (
        <Card key={p.id}>
          {editing?.id === p.id ? (
            <>
              <Field label="Nom du lieu" value={editing.label} onChangeText={(v) => setEditing({ id: p.id, label: cleanText(v).slice(0, 40) })} autoFocus />
              <Button label="Enregistrer" onPress={() => void rename()} loading={busy} />
              <Button label="Annuler" variant="link" onPress={() => setEditing(null)} disabled={busy} />
            </>
          ) : (
            <>
              <Heading>{p.label}</Heading>
              <Body muted>{p.address}</Body>
              {p.kind === "other" ? <Button label="Renommer" variant="secondary" onPress={() => setEditing({ id: p.id, label: p.label })} /> : null}
              <Button label="Supprimer" variant="link" onPress={() => remove(p)} />
            </>
          )}
        </Card>
      ))}
      {adding ? (
        <Card>
          <Segmented
            options={[{ value: "home", label: "Domicile" }, { value: "work", label: "Travail" }, { value: "other", label: "Autre" }]}
            value={kind}
            onChange={setKind}
          />
          {kind === "other" ? <Field label="Nom du lieu" value={label} onChangeText={(v) => setLabel(cleanText(v).slice(0, 40))} placeholder="Ex. : Bureau, Maman" /> : null}
          <Field
            label="Adresse"
            value={point ? (point.name ?? point.address) : query}
            onChangeText={(v) => {
              setPoint(null);
              setQuery(v);
            }}
            placeholder="Saisissez l'adresse"
            autoCorrect={false}
          />
          <ErrorText>{search.error}</ErrorText>
          {!point
            ? search.suggestions.map((s) => (
                <Row
                  key={s.placeId}
                  title={s.primaryText}
                  subtitle={s.secondaryText}
                  onPress={() =>
                    void search
                      .pick(s)
                      .then(setPoint)
                      .catch((e: unknown) => setError(describeApiError(e)))
                  }
                />
              ))
            : null}
          <View style={{ gap: 8 }}>
            <Button label="Enregistrer" onPress={() => void save()} disabled={!point} loading={busy} />
            <Button label="Annuler" variant="link" onPress={reset} disabled={busy} />
          </View>
        </Card>
      ) : places.length < max ? (
        <Button label="Ajouter un lieu" onPress={() => setAdding(true)} />
      ) : (
        <Body muted>Vous avez atteint le nombre maximal de lieux enregistrés.</Body>
      )}
    </Screen>
  );
}
