import type { Context } from "../contract.ts";
import { draw, type Row } from "./sections.ts";

/**
 * Shows rows page by page above the editor. A layer cannot open a window over the conversation or hear the mouse wheel,
 * so the pages are turned with a choice.
 */
export async function show({ ui }: Pick<Context, "ui">, widget: string, title: string, rows: readonly Row[], screenRows = process.stdout.rows || 24): Promise<void> {
  const page = Math.max(5, Math.floor(screenRows * 0.72) - 6);
  const last = Math.max(0, Math.ceil(rows.length / page) - 1);
  try {
    for (let at = 0; ; ) {
      const part = rows.slice(at * page, (at + 1) * page);
      ui.setWidget(widget, (width) => part.map((row) => draw(row, width)));
      const choices = [...(at < last ? ["Next page"] : []), ...(at > 0 ? ["Previous page"] : []), "Close"];
      const choice = await ui.select(last > 0 ? `${title}  ${at + 1}/${last + 1}` : title, choices);
      if (choice === "Next page") at++;
      else if (choice === "Previous page") at--;
      else return;
    }
  } finally {
    ui.setWidget(widget, undefined);
  }
}
