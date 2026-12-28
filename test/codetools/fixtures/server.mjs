import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const mode = process.argv[2] ?? "normal";
if (mode === "exit") process.exit(1);
let input = Buffer.alloc(0);
let currentUri;
const range = {
  start: { line: 0, character: 0 },
  end: { line: 0, character: 3 },
};
function frame(value) {
  const body = Buffer.from(JSON.stringify(value));
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`),
    body,
  ]);
}
function send(value) {
  process.stdout.write(frame({ jsonrpc: "2.0", ...value }));
}
function respond(message) {
  if (mode === "never") return;
  if (
    mode === "stall-definition" &&
    message.method === "textDocument/definition"
  )
    return;
  if (message.method === "exit") process.exit(0);
  if (
    message.method === "textDocument/didOpen" ||
    message.method === "textDocument/didChange"
  ) {
    currentUri = message.params.textDocument.uri;
    const text =
      message.params.textDocument.text ?? message.params.contentChanges[0].text;
    const notify = frame({
      jsonrpc: "2.0",
      method: "textDocument/publishDiagnostics",
      params: {
        uri: currentUri,
        diagnostics: [{ range, severity: 1, message: `é漢 ${text.trim()}` }],
      },
    });
    // Split inside a multibyte character, then coalesce the remainder with another frame.
    const split = notify.indexOf(Buffer.from("漢")) + 1;
    process.stdout.write(notify.subarray(0, split), () =>
      process.stdout.write(
        Buffer.concat([
          notify.subarray(split),
          frame({
            jsonrpc: "2.0",
            method: "window/logMessage",
            params: { message: "done" },
          }),
        ]),
      ),
    );
    return;
  }
  if (message.id === undefined || !message.method) return;
  let result = null;
  const uri = message.params?.textDocument?.uri ?? currentUri;
  if (message.method === "initialize") {
    result = {
      capabilities: {
        textDocumentSync: 1,
        renameProvider: { prepareProvider: true },
      },
    };
    for (const [id, method, params] of [
      [
        901,
        "workspace/configuration",
        { items: [{ section: "x" }, { section: "y" }] },
      ],
      [902, "client/registerCapability", { registrations: [] }],
      [903, "window/workDoneProgress/create", { token: "x" }],
    ])
      send({ id, method, params });
  }
  if (message.method === "textDocument/definition") result = [{ uri, range }];
  if (message.method === "textDocument/references")
    result = [0, 1, 2].map((line) => ({
      uri,
      range: { ...range, start: { line, character: 0 } },
    }));
  if (message.method === "textDocument/documentSymbol")
    result = ["first", "second"].map((name) => ({
      name,
      kind: 12,
      range,
      selectionRange: range,
    }));
  if (message.method === "workspace/symbol")
    result = [
      { name: "first", kind: 12, location: { uri: currentUri, range } },
    ];
  if (message.method === "textDocument/prepareRename") result = range;
  if (message.method === "textDocument/rename") {
    const other = pathToFileURL(
      join(dirname(fileURLToPath(uri)), "other.ts"),
    ).href;
    result = {
      changes: {
        [uri]: [
          { range, newText: message.params.newName },
          {
            range: {
              start: { line: 1, character: 0 },
              end: { line: 1, character: 3 },
            },
            newText: message.params.newName,
          },
        ],
        [other]: [{ range, newText: message.params.newName }],
      },
    };
  }
  send({ id: message.id, result });
}
process.stdin.on("data", (chunk) => {
  input = Buffer.concat([input, chunk]);
  while (true) {
    const end = input.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(
      /Content-Length: (\d+)/i.exec(input.subarray(0, end).toString())[1],
    );
    if (input.length < end + 4 + length) return;
    const message = JSON.parse(input.subarray(end + 4, end + 4 + length));
    input = input.subarray(end + 4 + length);
    respond(message);
  }
});
