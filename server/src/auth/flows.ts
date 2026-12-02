/** The sign-in steps that are throttled. Each has its own budget. */
export const AuthFlow = {
  VerifyOidcSignIn: 'verify-oidc-sign-in',
  PairSso: 'pair-sso',
  SetUp: 'set-up',
  SpendSignInLink: 'spend-sign-in-link',
} as const;
/** One of the values in {@link AuthFlow}. */
export type AuthFlow = (typeof AuthFlow)[keyof typeof AuthFlow];
