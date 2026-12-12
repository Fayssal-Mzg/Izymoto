export interface GuardInput {
  profile?: string | null;
  // Canal de mises à jour (expo-updates), figé dans la compilation native.
  channel?: string | null;
  firebaseProjectId: string | undefined;
  apiBaseUrl: string | undefined;
}
export function nonProductionConfigProblems(input: GuardInput): string[];
export function assertNonProductionConfig(input: GuardInput): void;
