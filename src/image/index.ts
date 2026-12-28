import type { FeatureModule } from "../contract.ts";
import { textResult } from "../contract.ts";

export interface ImageSettings {
  model: string;
  maxCount: number;
  sizes: string[];
  timeoutSeconds: number;
}

export const image: FeatureModule = {
  name: "image",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        model: { type: "string", maxLength: 200 },
        maxCount: { type: "integer", minimum: 1, maximum: 4 },
        sizes: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: { type: "string", pattern: "^[0-9]{2,4}x[0-9]{2,4}$" },
        },
        timeoutSeconds: { type: "number", minimum: 0.01, maximum: 600 },
      },
    },
    defaults: {
      model: "",
      maxCount: 4,
      sizes: ["256x256", "512x512", "1024x1024"],
      timeoutSeconds: 120,
    },
  },
  setup(api, shared) {
    for (const edit of [false, true]) {
      api.registerTool({
        name: edit ? "image_edit" : "image_generate",
        description: edit
          ? "Edit local reference images through opencodex and save PNG files."
          : "Generate images through opencodex and save PNG files.",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: edit ? ["prompt", "images"] : ["prompt"],
          properties: {
            prompt: { type: "string", minLength: 1, maxLength: 16000 },
            size: { type: "string", maxLength: 20 },
            name: { type: "string", minLength: 1, maxLength: 80 },
            ...(edit
              ? {
                  images: {
                    type: "array",
                    minItems: 1,
                    maxItems: 4,
                    items: { type: "string", minLength: 1, maxLength: 4096 },
                  },
                }
              : { count: { type: "integer", minimum: 1, maximum: 4 } }),
          },
        },
        async execute(args, context) {
          try {
            const { requestImage } = await import("./client.ts");
            return await requestImage(
              args,
              context,
              shared.agentDir(),
              shared.settings<ImageSettings>("image"),
              edit,
            );
          } catch (error) {
            return textResult(
              `Image request failed: ${error instanceof Error ? error.message : String(error)}`,
              undefined,
              true,
            );
          }
        },
      });
    }
  },
};
