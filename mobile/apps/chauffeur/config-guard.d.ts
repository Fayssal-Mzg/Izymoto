export interface GuardInput {
  profile: string | undefined;
  firebaseProjectId: string | undefined;
  apiBaseUrl: string | undefined;
}
export function nonProductionConfigProblems(input: GuardInput): string[];
export function assertNonProductionConfig(input: GuardInput): void;
