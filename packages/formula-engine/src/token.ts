export type TokenKind =
  | "number"
  | "string"
  | "identifier"
  | "operator"
  | "comma"
  | "lparen"
  | "rparen"
  | "eof";

export interface Token {
  kind: TokenKind;
  value: string;
  offset: number;
  line: number;
  column: number;
}
