export type FormulaErrorCode =
  | "FORMULA_SYNTAX_ERROR"
  | "FORMULA_UNKNOWN_FUNCTION"
  | "FORMULA_UNKNOWN_IDENTIFIER"
  | "FORMULA_FIELD_NOT_FOUND"
  | "FORMULA_FIELD_TYPE_NOT_SUPPORTED"
  | "FORMULA_TYPE_ERROR"
  | "FORMULA_ARGUMENT_ERROR"
  | "FORMULA_DIVISION_BY_ZERO"
  | "FORMULA_TOO_COMPLEX"
  | "FORMULA_RESULT_TOO_LARGE";

export interface FormulaErrorDetails {
  offset?: number;
  line?: number;
  column?: number;
  [key: string]: unknown;
}

export class FormulaEngineError extends Error {
  readonly code: FormulaErrorCode;
  readonly details: FormulaErrorDetails;

  constructor(code: FormulaErrorCode, message: string, details: FormulaErrorDetails = {}) {
    super(message);
    this.name = "FormulaEngineError";
    this.code = code;
    this.details = details;
  }
}

export function formulaError(
  code: FormulaErrorCode,
  message: string,
  details: FormulaErrorDetails = {},
): FormulaEngineError {
  return new FormulaEngineError(code, message, details);
}
