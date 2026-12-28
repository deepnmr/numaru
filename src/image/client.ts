import { readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ToolContext, ToolResult } from "../contract.ts";
import { textResult } from "../contract.ts";
import {
  ensurePrivateDir,
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import type { ImageSettings } from "./index.ts";

let counter = 0;
export function validPng(bytes: Buffer): boolean {
  return (
    bytes.length >= 33 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString("ascii", 12, 16) === "IHDR" &&
    bytes.readUInt32BE(16) > 0 &&
    bytes.readUInt32BE(20) > 0
  );
}

export async function requestImage(
  args: Record<string, unknown>,
  context: ToolContext,
  agentDir: string,
  settings: ImageSettings,
  edit: boolean,
): Promise<ToolResult> {
  if (
    typeof args.prompt !== "string" ||
    !args.prompt.trim() ||
    args.prompt.length > 16000
  )
    throw new Error("prompt must contain 1..16000 characters");
  if (
    args.name !== undefined &&
    (typeof args.name !== "string" || !/^[A-Za-z0-9 -]{1,80}$/.test(args.name))
  )
    throw new Error(
      "name must contain only letters, digits, spaces or dashes; path parts are refused",
    );
  const count = args.count ?? 1;
  if (
    !Number.isInteger(count) ||
    Number(count) < 1 ||
    Number(count) > Math.min(4, settings.maxCount)
  )
    throw new Error("count exceeds image.maxCount");
  const size = args.size ?? settings.sizes[0];
  if (typeof size !== "string" || !settings.sizes.includes(size))
    throw new Error("size is not in image.sizes");
  const data = readJsonFile(join(agentDir, "models.json"));
  const provider =
    isRecord(data) && isRecord(data.providers)
      ? data.providers.opencodex
      : undefined;
  if (
    !isRecord(provider) ||
    typeof provider.baseUrl !== "string" ||
    typeof provider.apiKey !== "string"
  )
    throw new Error("opencodex provider is missing; run nmr models sync");
  const ids = Array.isArray(provider.models)
    ? provider.models
        .filter(isRecord)
        .map((m) => m.id)
        .filter((id): id is string => typeof id === "string")
    : [];
  // Auto-selection uses the first image-named model in lexical order, independent of input-vision support.
  const model =
    settings.model || ids.filter((id) => /image/i.test(id)).sort()[0];
  if (!model || !ids.includes(model))
    throw new Error("image model is missing; run nmr models sync");
  const body: Record<string, unknown> = {
    model,
    prompt: args.prompt,
    size,
    n: count,
    response_format: "b64_json",
  };
  if (edit) {
    if (
      !Array.isArray(args.images) ||
      args.images.length < 1 ||
      args.images.length > 4
    )
      throw new Error("images must contain 1..4 paths");
    const cwd = realpathSync(context.cwd);
    body.images = args.images.map((path: unknown) => {
      if (typeof path !== "string")
        throw new Error("image path must be a string");
      const file = realpathSync(resolve(cwd, path));
      const rel = relative(cwd, file);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
        throw new Error("reference image must be inside session cwd");
      const mime = (
        {
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".webp": "image/webp",
        } as Record<string, string>
      )[extname(file).toLowerCase()];
      if (
        !mime ||
        !statSync(file).isFile() ||
        statSync(file).size > 20 * 1024 * 1024
      )
        throw new Error("reference must be PNG/JPEG/WebP under 20 MiB");
      const bytes = readFileSync(file);
      if (
        !(mime === "image/png"
          ? validPng(bytes)
          : mime === "image/jpeg"
            ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
            : bytes.toString("ascii", 0, 4) === "RIFF" &&
              bytes.toString("ascii", 8, 12) === "WEBP")
      )
        throw new Error("reference image has invalid contents");
      return { image_url: `data:${mime};base64,${bytes.toString("base64")}` };
    });
  }
  const response = await fetch(
    `${provider.baseUrl.replace(/\/$/, "")}/images/${edit ? "edits" : "generations"}`,
    {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: context.signal
        ? AbortSignal.any([
            context.signal,
            AbortSignal.timeout(settings.timeoutSeconds * 1000),
          ])
        : AbortSignal.timeout(settings.timeoutSeconds * 1000),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`opencodex HTTP ${response.status}`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("endpoint returned no body");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > Number(count) * 28 * 1024 * 1024)
        throw new Error("image response exceeds size limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
  const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (
    !isRecord(result) ||
    !Array.isArray(result.data) ||
    result.data.length !== count
  )
    throw new Error("endpoint returned an unexpected image count");
  if (typeof result.model !== "string" || !result.model)
    throw new Error("endpoint did not report the answering model");
  const images = result.data.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.b64_json !== "string")
      throw new Error("endpoint did not return base64 image data");
    const bytes = Buffer.from(entry.b64_json, "base64");
    if (bytes.length > 20 * 1024 * 1024)
      throw new Error("image exceeds 20 MiB");
    if (!validPng(bytes))
      throw new Error("endpoint did not return a valid PNG signature and IHDR");
    return bytes;
  });
  const parent = ensurePrivateDir(join(realpathSync(context.cwd), ".numaru"));
  const dir = ensurePrivateDir(join(parent, "images"));
  const slug = (typeof args.name === "string" ? args.name : "image")
    .toLowerCase()
    .replace(/ +/g, "-");
  const paths = images.map((bytes) => {
    const path = join(dir, `${slug}-${Date.now()}-${++counter}.png`);
    writePrivateFile(path, bytes);
    return path;
  });
  // The proxy may route the catalog id to another image model: say which one answered, never hide it.
  const routed = result.model !== model;
  const note = routed
    ? `requested model: ${model}; answered by: ${result.model} (the proxy routed the request to another model)`
    : `model: ${result.model}`;
  const output = textResult(`${paths.join("\n")}\n${note}`, {
    paths,
    model: result.model,
    requested: model,
    answered: result.model,
    routed,
  });
  for (const bytes of images)
    output.content.push({
      type: "image",
      data: bytes.toString("base64"),
      mimeType: "image/png",
    });
  return output;
}
