// Self-contained so the installed git hook can check staged blobs with the same rules.
// undefined: absent, empty: disguised or duplicate, otherwise the exact reserved line.
export function provenanceLine(text: string): string | undefined {
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n?|\n/);
  if (lines[0]?.trim() !== "---") return;
  let found: string | undefined;
  for (const line of lines.slice(1)) {
    if (line === "---") break;
    const key = line.split(/[:：]/, 1)[0];
    if (!key || key === line) continue;
    const folded = key.normalize("NFKD").toLowerCase()
      .replace(/[\p{Default_Ignorable_Code_Point}\p{M}\p{Cc}\s'"“”‘’]/gu, "")
      .replace(/[рρ]/g, "p").replace(/[оο]/g, "o").replace(/ν/g, "v")
      .replace(/[еε]/g, "e").replace(/[аα]/g, "a").replace(/с/g, "c");
    if (folded !== "provenance") continue;
    if (found !== undefined || !line.startsWith("provenance: ")) return "";
    found = line;
  }
  return found;
}
