import { useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useSession } from "../src/session";
import { Button, colors } from "../src/ui";

// Bienvenue (premier lancement) : trois écrans courts, de simples aplats (aucune photo inventée).
// Promesse : « moto premium grand tourisme », jamais un modèle précis (D-028).
const SLIDES = [
  { background: colors.navy, title: "Une moto premium grand tourisme", text: "Un trajet confortable, à moto, dans Paris et en Île-de-France : aéroports, gares, rendez-vous." },
  { background: "#12305F", title: "Équipement fourni", text: "Casque, charlotte et gants vous sont remis par votre chauffeur. Vous n'avez rien à apporter." },
  { background: "#0F5E55", title: "Plus rapide dans les bouchons", text: "Fendez la circulation et arrivez à l'heure, là où une voiture reste bloquée." },
];

export default function Welcome() {
  const { markWelcomeSeen } = useSession();
  const { width } = useWindowDimensions();
  const scroll = useRef<ScrollViewInstance>(null);
  const [index, setIndex] = useState(0);
  const last = index === SLIDES.length - 1;

  const next = () => {
    if (last) {
      void markWelcomeSeen();
      return;
    }
    scroll.current?.scrollTo({ x: (index + 1) * width, animated: true });
    setIndex(index + 1);
  };

  return (
    <SafeAreaView style={styles.root}>
      <ScrollView
        ref={scroll}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={styles.pager}
      >
        {SLIDES.map((slide) => (
          <View key={slide.title} style={[styles.slide, { width, backgroundColor: slide.background }]}>
            <Text style={styles.title}>{slide.title}</Text>
            <Text style={styles.text}>{slide.text}</Text>
          </View>
        ))}
      </ScrollView>
      <View style={styles.footer}>
        <View style={styles.dots}>
          {SLIDES.map((slide, i) => (
            <View key={slide.title} style={[styles.dot, i === index && styles.dotActive]} />
          ))}
        </View>
        <Button label={last ? "Commencer" : "Suivant"} onPress={next} />
        {last ? null : <Button label="Passer" variant="link" onPress={() => void markWelcomeSeen()} />}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  pager: { flex: 1 },
  slide: { flex: 1, padding: 28, justifyContent: "flex-end", gap: 12, paddingBottom: 48 },
  title: { fontSize: 32, fontWeight: "700", color: colors.white },
  text: { fontSize: 18, lineHeight: 26, color: "#E6EDF7" },
  footer: { padding: 20, gap: 12 },
  dots: { flexDirection: "row", justifyContent: "center", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.border },
  dotActive: { backgroundColor: colors.navy },
});
