export function parseClipboardMatrix(input: string): string[][] {
  if (input.length === 0) return [[""]];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let endedWithNewline = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index]!;
    if (quoted) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += character;
      }
      endedWithNewline = false;
      continue;
    }
    if (character === '"' && cell.length === 0) {
      quoted = true;
      endedWithNewline = false;
    } else if (character === "\t") {
      row.push(cell);
      cell = "";
      endedWithNewline = false;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && input[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      endedWithNewline = true;
    } else {
      cell += character;
      endedWithNewline = false;
    }
  }
  if (quoted) throw new Error("剪贴板内容包含未闭合的引号");
  if (!endedWithNewline || row.length > 0 || cell.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
