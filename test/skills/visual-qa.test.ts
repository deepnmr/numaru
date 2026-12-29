import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const scripts = fileURLToPath(new URL("../../skills/visual-qa/scripts/", import.meta.url));
let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "numaru-visual-")));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(script: string, ...args: string[]) {
  const done = spawnSync("node", [join(scripts, script), ...args], { encoding: "utf8", cwd: dir });
  return { code: done.status, error: done.stderr, value: done.stdout ? (JSON.parse(done.stdout) as Record<string, unknown>) : undefined };
}

type Pixel = readonly number[];
interface Shape {
  color?: number;
  depth?: number;
  filter?: number;
  extra?: [string, Buffer][];
  interlaced?: boolean;
}
/** Writes rows of samples as a PNG, with the given filter on every row. */
function png(name: string, width: number, rows: Pixel[], { color = 6, depth = 8, filter = 0, extra = [], interlaced = false }: Shape = {}): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const step = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color]!;
  const lines = rows.map((row, y) =>
    Buffer.from([
      filter,
      ...row.map((value, x) => {
        const left = x >= step ? row[x - step]! : 0;
        const up = y > 0 ? rows[y - 1]![x]! : 0;
        const corner = x >= step && y > 0 ? rows[y - 1]![x - step]! : 0;
        const nearest = [left, up, corner].map((item) => [Math.abs(left + up - corner - item), item] as const).reduce((best, item) => (item[0] < best[0] ? item : best))[1];
        return (value - [0, left, up, (left + up) >> 1, nearest][filter]!) & 255;
      }),
    ]),
  );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(rows.length, 4);
  header.set([depth, color, 0, 0, interlaced ? 1 : 0], 8);
  const path = join(dir, name);
  writeFileSync(path, Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), ...extra.map(([type, data]) => chunk(type, data)), chunk("IDAT", deflateSync(Buffer.concat(lines))), chunk("IEND", Buffer.alloc(0))]));
  return path;
}
const picture = (width: number, height: number, at: (x: number, y: number) => Pixel) => Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => at(x, y)).flat());
const noise = (x: number, y: number): Pixel => [(x * 37 + y * 11) & 255, (x * y * 7) & 255, (x * 3) ^ (y * 5), 255];

test("every row filter and every color type is read to the same picture", () => {
  const base = png("base.png", 16, picture(16, 16, noise));
  for (const filter of [1, 2, 3, 4]) expect(run("visual-qa.mjs", "image-diff", base, png("f.png", 16, picture(16, 16, noise), { filter })).value).toMatchObject({ diffPixels: 0, similarityScore: 100, hotspots: [] });
  const rgb = png("rgb.png", 16, picture(16, 16, (x, y) => noise(x, y).slice(0, 3)), { color: 2, filter: 4 });
  expect(run("visual-qa.mjs", "image-diff", base, rgb).value).toMatchObject({ diffPixels: 0 });
  const stripes = png("stripes.png", 16, picture(16, 2, (x) => (x % 2 ? [255, 0, 0, 255] : [0, 0, 255, 0])));
  const palette: [string, Buffer][] = [["PLTE", Buffer.from([0, 0, 255, 255, 0, 0])], ["tRNS", Buffer.from([0])]];
  expect(run("visual-qa.mjs", "image-diff", stripes, png("p.png", 16, [[0x55, 0x55], [0x55, 0x55]], { color: 3, depth: 1, extra: palette })).value).toMatchObject({ diffPixels: 0, alphaChannelIntact: true });
  const gray = png("gray.png", 2, [[7, 9]], { color: 0 });
  expect(run("visual-qa.mjs", "image-diff", gray, png("ga.png", 2, [[7, 255, 9, 255]], { color: 4 })).value).toMatchObject({ diffPixels: 0 });
});

test("a changed corner is one region; other sizes and lost transparency are told", () => {
  const before = png("a.png", 80, picture(80, 40, () => [10, 20, 30, 255]));
  const after = png("b.png", 80, picture(80, 40, (x, y) => (x >= 70 && y < 5 ? [0, 0, 0, 255] : [10, 20, 30, 255])));
  expect(run("visual-qa.mjs", "image-diff", before, after).value).toMatchObject({
    dimensionsMatch: true,
    totalPixels: 3200,
    diffPixels: 50,
    diffRatio: 0.0156,
    similarityScore: 98,
    hotspots: [{ gridX: 7, gridY: 0, x: 70, y: 0, width: 10, height: 5, diffRatio: 1 }],
  });
  const clear = png("c.png", 40, picture(40, 40, () => [10, 20, 30, 0]));
  expect(run("visual-qa.mjs", "image-diff", clear, before).value).toMatchObject({ dimensionsMatch: false, alphaChannelIntact: false, totalPixels: 1600 });
  const one = png("d.png", 80, picture(80, 40, (x, y) => (x + y === 0 ? [11, 20, 30, 255] : [10, 20, 30, 255])));
  expect(run("visual-qa.mjs", "image-diff", before, one).value).toMatchObject({ similarityScore: 99, diffPixels: 1 });
});

test("what cannot be read is refused with a reason", () => {
  const good = png("a.png", 1, [[1, 2, 3, 4]]);
  writeFileSync(join(dir, "no.png"), "x".repeat(100));
  for (const [path, reason] of [
    [join(dir, "no.png"), "not a PNG"],
    [png("i.png", 1, [[1, 2, 3, 4]], { interlaced: true }), "interlaced"],
    [png("d.png", 1, [[1, 2, 3, 4, 5, 6, 7, 8]], { depth: 16 }), "16 bits"],
    [png("t.png", 9, [[1, 2, 3, 4]]), "cut off"],
    [join(dir, "absent.png"), "ENOENT"],
  ] as const) {
    const result = run("visual-qa.mjs", "image-diff", good, path);
    expect(result.code).toBe(1);
    expect(result.error).toContain(reason);
  }
  expect(run("visual-qa.mjs", "nothing").error).toContain("usage");
  expect(run("visual-qa.mjs", "tui-check", good, "--cols", "x").error).toContain("--cols");
});

test("terminal text is measured in columns, not in characters", () => {
  const check = (text: string, ...more: string[]) => {
    writeFileSync(join(dir, "t.txt"), text);
    return run("visual-qa.mjs", "tui-check", join(dir, "t.txt"), ...more).value;
  };
  expect(check("┌────┐\n│한글│\n└────┘\n", "--cols", "6")).toMatchObject({ lineCount: 3, maxWidth: 6, overflowLines: [], borderMisaligned: false, wideCharColumns: [1, 3], hasAnsi: false });
  expect(check("┌────┐\n│한글 │\n└────┘", "--cols=6")).toMatchObject({ maxWidth: 7, overflowLines: [{ line: 2, width: 7 }], borderMisaligned: true });
  expect(check("\u001b[1;31mred\u001b[0m e\u0301 \u001b]0;title\u0007✅")).toMatchObject({ lineWidths: [8], hasAnsi: true, expectedColumns: 80 });
});

const screen = (output: string, cols = 10, rows = 4) => {
  writeFileSync(join(dir, "in.ansi"), output);
  const { value } = run("terminal.mjs", "--out", join(dir, "out"), "--cols", String(cols), "--rows", String(rows), "--from-file", join(dir, "in.ansi"));
  return { text: readFileSync(join(dir, "out", "terminal.txt"), "utf8"), html: readFileSync(join(dir, "out", "terminal.html"), "utf8"), ...value } as { text: string; html: string; wrappedRows: number[] };
};

test("the screen is what a terminal would show after all movements", () => {
  expect(screen("one\r\ntwo\x1b[1;2HXX\x1b[2;1H\x1b[K2").text).toBe("oXX\n2\n");
  expect(screen("1\r\n2\r\n3\r\n4\r\n5").text).toBe("2\n3\n4\n5\n");
  expect(screen("shell\x1b[?1049hfull\x1b[?1049l$").text).toBe("shell$\n");
  expect(screen("a\r\nb\r\nc\r\nd\x1b[2;3r\x1b[2;1H\x1b[M").text).toBe("a\nc\n\nd\n");
  expect(screen("a\r\nb\r\nc\x1b[2;1H\x1b[Lnew").text).toBe("a\nnew\nb\nc\n");
  expect(screen("abcdef\x1b[1;2H\x1b[2P\x1b[1@").text).toBe("a def\n");
  expect(screen("\x1b(0lqk\x1b(B|").text).toBe("┌─┐|\n");
  expect(screen("ab\tc\bd").text).toBe("ab      d\n");
  expect(screen("한글\x1b[1;2Hx").text).toBe(" x글\n");
});

test("a line that is too long is reported, also when a wide character does not fit", () => {
  expect(screen("0123456789")).toMatchObject({ wrappedRows: [], text: "0123456789\n" });
  expect(screen("0123456789a")).toMatchObject({ wrappedRows: [1], text: "0123456789\na\n" });
  expect(screen("012345678한")).toMatchObject({ wrappedRows: [1], text: "012345678\n한\n" });
});

test("colors reach the page and text cannot become markup", () => {
  const { html } = screen("\x1b[1;38;2;1;2;3;44m<b>\x1b[0m\x1b[7mr\x1b[27m\x1b[38;5;196mq\x1b[4:0m");
  expect(html).toContain('style="color:rgb(1,2,3);background:#3b78ff;font-weight:bold">&#60;</b>');
  expect(html).toContain('style="color:#0c0c0c;background:#cccccc">r</b>');
  expect(html).toContain('style="color:rgb(255,0,0)">q</b>');
});

test("a program in a real terminal gets keys, sees the size, and is ended", () => {
  const program = 'printf "size "; stty size; printf "name? "; read n; echo "hello $n"; sleep 60';
  const result = run("terminal.mjs", "--out", join(dir, "live"), "--cols", "40", "--rows", "10", "--wait", "name?", "--input", "한글{Enter}", "--wait", "hello", "--", "sh", "-c", program);
  expect(result.error).toBe("");
  expect(result.value).toMatchObject({ exitCode: null, missing: null, cols: 40 });
  const shown = readFileSync(join(dir, "live", "terminal.txt"), "utf8");
  expect(shown).toContain("size 10 40");
  expect(shown).toContain("hello 한글");
  const failed = run("terminal.mjs", "--out", join(dir, "gone"), "--timeout", "1", "--wait", "never", "--", "sh", "-c", "echo bye; exit 3");
  expect(failed).toMatchObject({ code: 1, value: { exitCode: 3, missing: "never" } });
  expect(readFileSync(join(dir, "gone", "terminal.txt"), "utf8")).toContain("bye");
}, 30_000);

test("the texts of the skill name fields and points that exist", () => {
  const skill = join(scripts, "..");
  const text = ["SKILL.md", ...readdirSync(join(skill, "references")).map((name) => join("references", name))].map((name) => readFileSync(join(skill, name), "utf8")).join("\n");
  writeFileSync(join(dir, "t.txt"), "a\n");
  const one = png("a.png", 1, [[1, 2, 3, 4]]);
  const fields = new Set([run("visual-qa.mjs", "tui-check", join(dir, "t.txt")).value!, run("visual-qa.mjs", "image-diff", one, one).value!].flatMap(Object.keys));
  const named = [...text.matchAll(/\b(?:overflowLines|borderMisaligned|wideCharColumns|hotspots|alphaChannelIntact)\b/g)].map(([name]) => name);
  expect(new Set(named).size).toBe(5);
  for (const name of named) expect(fields).toContain(name);
  const points = new Set([...text.matchAll(/^- ([A-J]\d+) /gm)].map((match) => match[1]!));
  for (const [, point] of text.matchAll(/\b([A-J]\d{1,2})\b/g)) expect(points).toContain(point!);
  for (const [letter, count] of Object.entries({ A: 13, B: 8, C: 8, D: 4, E: 7, F: 9, G: 7, H: 19, I: 5, J: 2 })) expect([letter, [...points].filter((point) => point.startsWith(letter)).length]).toEqual([letter, count]);
});

test("a flow that cannot be understood is refused before a browser starts", () => {
  for (const flow of ["x=slow:/api", "x=held:", "x=twice:/api", "x"]) expect(run("capture.mjs", "--out", dir, "--page", "a=http://127.0.0.1:1/", "--flow", flow).error).toContain("not understood");
  expect(run("capture.mjs", "--out", dir, "--page", "a=http://127.0.0.1:1/", "--scale", "4").error).toContain("--scale");
  expect(run("pair.mjs", "a.png").error).toContain("usage");
});
