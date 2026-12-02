function quoteCell(value: string): string {
  return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function serializeClipboardMatrix(matrix: string[][]): string {
  return matrix.map((row) => row.map(quoteCell).join("\t")).join("\n");
}
