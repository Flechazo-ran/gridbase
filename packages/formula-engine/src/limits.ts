export const FORMULA_LIMITS = {
  maxExpressionLength: 4_000,
  maxTokens: 1_000,
  maxAstDepth: 64,
  maxFunctionArgs: 50,
  maxFieldReferences: 100,
  maxEvaluationSteps: 10_000,
  maxResultStringLength: 10_000,
} as const;
