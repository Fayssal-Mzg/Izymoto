// Numéro vérifié du profil (D-034 / lot SMS). Équivalent local de `isPhoneVerifiedProfile` de
// `lib/phone/verification.ts` (autre branche) : la fusion unifiera les deux.
export function isPhoneVerifiedProfile(user: Record<string, unknown> | undefined): boolean {
  return (
    !!user &&
    user.phoneVerified === true &&
    typeof user.phoneNumber === "string" &&
    user.phoneNumber !== "" &&
    user.phoneVerifiedNumber === user.phoneNumber
  );
}
