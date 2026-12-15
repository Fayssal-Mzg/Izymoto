import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { DIAL_CODES } from "./phone";
import { colors, Field } from "./ui";

// Saisie du téléphone : indicatif (liste courte + saisie libre, +33 par défaut) puis numéro.
export function PhoneField(props: {
  dialCode: string;
  onDialCodeChange: (value: string) => void;
  phone: string;
  onPhoneChange: (value: string) => void;
}) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.label}>Pays</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 8 }}>
        {DIAL_CODES.map((item) => {
          const selected = props.dialCode.trim() === item.code;
          return (
            <Pressable
              key={item.code}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${item.label} ${item.code}`}
              onPress={() => props.onDialCodeChange(item.code)}
              style={[styles.chip, selected && styles.chipSelected]}
            >
              <Text style={[styles.chipLabel, selected && { color: colors.white }]}>
                {item.label} {item.code}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <Field label="Indicatif" value={props.dialCode} onChangeText={props.onDialCodeChange} keyboardType="phone-pad" placeholder="+33" />
      <Field
        label="Téléphone"
        value={props.phone}
        onChangeText={props.onPhoneChange}
        placeholder="06 12 34 56 78"
        keyboardType="phone-pad"
        autoComplete="tel"
        textContentType="telephoneNumber"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: "600", color: colors.navy },
  chip: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  chipSelected: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipLabel: { fontSize: 14, color: colors.navy },
});
