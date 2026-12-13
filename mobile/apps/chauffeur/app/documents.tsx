import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Image, Linking, Modal, Text, View } from "react-native";
import {
  SOURCE_LABELS,
  allowedSources,
  canManageDocuments,
  deleteDocument,
  documentErrorMessage,
  documentRows,
  getDocumentPreview,
  getDocumentReadUrl,
  requiredProgress,
  uploadDocument,
  type DocKind,
  type DocumentRow,
  type DocumentSource,
} from "@izymoto/shared";
import { useDriverDocuments } from "../src/hooks";
import { pickDocument, recoverPendingPhoto, type PickResult } from "../src/documentPicking";
import { useSession } from "../src/session";
import { blobToDataUrl } from "../src/blobToDataUrl";
import { clearTemporaryFiles, withTemporaryFilesCleared } from "../src/tempFiles";
import { Body, Button, Card, Chip, ErrorText, Heading, Loading, Screen, Title, colors } from "../src/ui";

// « Mes documents » (lot M3c) : dépôt, remplacement (compte en attente), suppression (en attente) et
// consultation des pièces du chauffeur. Aucune règle métier ici : le serveur décide (verrou des documents
// validés, quota, contenu réel du fichier) et l'appli affiche son verdict. Le chemin Storage n'apparaît jamais.
export default function Documents() {
  const { session } = useSession();
  if (session.status !== "ready" || !canManageDocuments(session.gate.kind)) return <Loading />;
  return <DocumentsContent uid={session.user.uid} status={session.gate.kind} />;
}

type Busy = "upload" | "delete" | "view";
interface Notice {
  text: string;
  tone: "error" | "success";
  settings?: boolean;
}

function DocumentsContent({ uid, status }: { uid: string; status: string }) {
  const { documents, loading, error } = useDriverDocuments(uid, true);
  const [busy, setBusy] = useState<Partial<Record<DocKind, Busy>>>({});
  const [notices, setNotices] = useState<Partial<Record<DocKind, Notice>>>({});
  const [openSources, setOpenSources] = useState<DocKind | null>(null);
  const [preview, setPreview] = useState<{ uri: string; label: string } | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  // Aperçu libéré au démontage de l'écran.
  useEffect(() => () => setPreview(null), []);
  // Un seul dépôt à la fois par type, même si l'on touche très vite.
  const inFlight = useRef<Set<DocKind>>(new Set());

  const setBusyFor = (kind: DocKind, value: Busy | null) =>
    setBusy((b) => {
      const next = { ...b };
      if (value) next[kind] = value;
      else delete next[kind];
      return next;
    });
  const notify = (kind: DocKind, notice: Notice | null) =>
    setNotices((n) => {
      const next = { ...n };
      if (notice) next[kind] = notice;
      else delete next[kind];
      return next;
    });

  const finishPick = useCallback(async (kind: DocKind, picked: PickResult) => {
    if (picked.status === "cancelled") return;
    if (picked.status === "denied") {
      notify(kind, {
        tone: "error",
        text: picked.canAskAgain
          ? "L'accès à l'appareil photo est nécessaire pour photographier un document. Réessayez et autorisez-le."
          : "L'accès à l'appareil photo est refusé. Autorisez-le dans les réglages du téléphone pour photographier un document.",
        settings: !picked.canAskAgain,
      });
      return;
    }
    if (picked.status === "error") {
      notify(kind, { tone: "error", text: picked.message });
      return;
    }
    // Fichiers temporaires (original, ré-encodage, copie du PDF) effacés après l'envoi, réussi ou non.
    const { file } = picked;
    await withTemporaryFilesCleared(file.temp, () => uploadDocument({ kind, uri: file.uri, contentType: file.contentType, filename: file.filename }));
    notify(kind, { tone: "success", text: "Document envoyé." });
  }, []);

  const deposit = async (kind: DocKind, source: DocumentSource) => {
    if (inFlight.current.has(kind)) return;
    inFlight.current.add(kind);
    setOpenSources(null);
    notify(kind, null);
    setBusyFor(kind, "upload");
    try {
      await finishPick(kind, await pickDocument(kind, source));
    } catch (e) {
      notify(kind, { tone: "error", text: documentErrorMessage(e) });
    } finally {
      inFlight.current.delete(kind);
      setBusyFor(kind, null);
    }
  };

  // Android : photo prise pendant que le système détruisait l'écran.
  useEffect(() => {
    let cancelled = false;
    void recoverPendingPhoto().then(async (found) => {
      if (!found) return;
      if (cancelled) {
        if (found !== "lost" && found.result.status === "ok") await clearTemporaryFiles(found.result.file.temp);
        return;
      }
      if (found === "lost") {
        Alert.alert("Photo non récupérée", "L'appli a été fermée pendant la prise de photo. Reprenez la photo du document.");
        return;
      }
      if (inFlight.current.has(found.kind)) {
        // Photo récupérée mais non envoyée : ses fichiers temporaires ne doivent pas rester.
        if (found.result.status === "ok") await clearTemporaryFiles(found.result.file.temp);
        return;
      }
      inFlight.current.add(found.kind);
      setBusyFor(found.kind, "upload");
      try {
        await finishPick(found.kind, found.result);
      } catch (e) {
        notify(found.kind, { tone: "error", text: documentErrorMessage(e) });
      } finally {
        inFlight.current.delete(found.kind);
        setBusyFor(found.kind, null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [finishPick]);

  const view = async (row: DocumentRow) => {
    const doc = documents[row.kind];
    const isPdf = doc?.contentType === "application/pdf";
    const open = async () => {
      if (inFlight.current.has(row.kind)) return;
      inFlight.current.add(row.kind);
      notify(row.kind, null);
      setBusyFor(row.kind, "view");
      try {
        // Lien signé de 5 minutes demandé à l'instant du toucher, utilisé tout de suite, jamais conservé.
        if (isPdf) await Linking.openURL(await getDocumentReadUrl(row.kind));
        else {
          // Image : téléchargée en mémoire et affichée en data URI (aucun cache d'images sur le disque).
          const uri = await getDocumentPreview(row.kind, blobToDataUrl);
          setPreviewFailed(false);
          setPreview({ uri, label: row.label });
        }
      } catch (e) {
        notify(row.kind, { tone: "error", text: documentErrorMessage(e) });
      } finally {
        inFlight.current.delete(row.kind);
        setBusyFor(row.kind, null);
      }
    };
    if (isPdf) {
      Alert.alert("Ouvrir le PDF", "Le PDF sera téléchargé sur votre téléphone.", [
        { text: "Annuler", style: "cancel" },
        { text: "Continuer", onPress: () => void open() },
      ]);
    } else {
      await open();
    }
  };

  const confirmDelete = (row: DocumentRow) => {
    Alert.alert("Supprimer ce document ?", `${row.label} sera supprimé. Vous pourrez en déposer un autre.`, [
      { text: "Annuler", style: "cancel" },
      {
        text: "Supprimer",
        style: "destructive",
        onPress: () => {
          void (async () => {
            if (inFlight.current.has(row.kind)) return;
            inFlight.current.add(row.kind);
            notify(row.kind, null);
            setBusyFor(row.kind, "delete");
            try {
              await deleteDocument(row.kind);
              notify(row.kind, { tone: "success", text: "Document supprimé." });
            } catch (e) {
              notify(row.kind, { tone: "error", text: documentErrorMessage(e) });
            } finally {
              inFlight.current.delete(row.kind);
              setBusyFor(row.kind, null);
            }
          })();
        },
      },
    ]);
  };

  const rows = documentRows(documents, status);
  const progress = requiredProgress(documents);

  return (
    <Screen>
      <Title>Mes documents</Title>
      <Body>
        {status === "pending"
          ? "Déposez vos documents : notre équipe les vérifie avant de valider votre compte. Vous pouvez les remplacer ou les supprimer tant que le compte n'est pas validé."
          : "Vos documents validés ne peuvent plus être modifiés ici."}
      </Body>
      <Chip label={progress.text} tone={progress.received === progress.total ? "success" : "warning"} />
      <ErrorText>{error}</ErrorText>
      {loading ? <Body muted>Chargement…</Body> : null}

      {rows.map((row) => {
        const state = busy[row.kind];
        const notice = notices[row.kind];
        const sourcesOpen = openSources === row.kind && !state;
        return (
          <Card key={row.kind}>
            <Heading>{row.label}</Heading>
            <Body muted>{row.statusText}</Body>
            {row.hint ? <Body muted>{row.hint}</Body> : null}
            {state === "upload" ? <Busy label="Envoi…" /> : null}
            {state === "delete" ? <Busy label="Suppression…" /> : null}
            {state === "view" ? <Busy label="Ouverture…" /> : null}
            {notice ? (
              notice.tone === "error" ? (
                <ErrorText>{notice.text}</ErrorText>
              ) : (
                <Body>{notice.text}</Body>
              )
            ) : null}
            {notice?.settings ? <Button label="Ouvrir les réglages" variant="secondary" onPress={() => void Linking.openSettings()} /> : null}

            {!state ? (
              <View style={{ gap: 8 }}>
                {row.canView ? <Button label="Voir" variant="secondary" onPress={() => void view(row)} /> : null}
                {row.deposit !== "none" && !sourcesOpen ? (
                  <Button
                    label={row.deposit === "replace" ? "Remplacer" : "Déposer"}
                    variant={row.deposit === "add" ? "primary" : "secondary"}
                    onPress={() => setOpenSources(row.kind)}
                  />
                ) : null}
                {sourcesOpen
                  ? [...allowedSources(row.kind)].map((source) => (
                      <Button key={source} label={SOURCE_LABELS[source]} variant="secondary" onPress={() => void deposit(row.kind, source)} />
                    ))
                  : null}
                {sourcesOpen ? <Button label="Annuler" variant="link" onPress={() => setOpenSources(null)} /> : null}
                {row.canDelete ? <Button label="Supprimer" variant="danger" onPress={() => confirmDelete(row)} /> : null}
              </View>
            ) : null}
          </Card>
        );
      })}

      <Body muted>Photo ou PDF, 10 Mo au maximum par document. Les photos sont réduites avant l'envoi et ne gardent pas leur position GPS.</Body>

      <Modal visible={preview !== null} animationType="slide" onRequestClose={() => setPreview(null)}>
        <View style={{ flex: 1, backgroundColor: colors.navy, padding: 16, gap: 12, justifyContent: "center" }}>
          {preview ? <Text style={{ color: colors.white, fontSize: 18, fontWeight: "700" }}>{preview.label}</Text> : null}
          {preview && !previewFailed ? (
            // Data URI en mémoire : libérée à la fermeture de l'aperçu et au démontage de l'écran.
            <Image
              accessibilityLabel={preview.label}
              source={{ uri: preview.uri }}
              resizeMode="contain"
              style={{ flex: 1, width: "100%" }}
              onError={() => setPreviewFailed(true)}
            />
          ) : null}
          {previewFailed ? <ErrorText>Cet aperçu n'a pas pu être affiché (format non pris en charge par le téléphone).</ErrorText> : null}
          <Button label="Fermer" onPress={() => setPreview(null)} />
        </View>
      </Modal>
    </Screen>
  );
}

function Busy({ label }: { label: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <ActivityIndicator color={colors.navy} />
      <Body muted>{label}</Body>
    </View>
  );
}
