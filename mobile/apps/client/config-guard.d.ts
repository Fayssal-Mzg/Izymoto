export interface GuardInput {
  profile?: string | null;
  // Canal de mises à jour (expo-updates), figé dans la compilation native.
  channel?: string | null;
  firebaseProjectId: string | undefined;
  apiBaseUrl: string | undefined;
}
export function nonProductionConfigProblems(input: GuardInput): string[];
export function assertNonProductionConfig(input: GuardInput): void;

export type AppVariant = "staging" | "prod";
export interface VariantGuardInput extends GuardInput {
  authDomain?: string | null;
  storageBucket?: string | null;
  variant: string | null | undefined;
}
export function resolveAppVariant(input: { variant?: string | null; profile?: string | null }): AppVariant;
export function variantConfigProblems(input: VariantGuardInput): string[];
export function assertVariantConfig(input: VariantGuardInput): void;

export function stripeKeyProblems(input: { variant: string | null | undefined; publishableKey: string | null | undefined }): string[];
