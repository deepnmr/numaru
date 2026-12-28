import { expect, test } from "bun:test";
import { logical } from "../../src/screen/captures.ts";
import { box, point } from "./fake.ts";
test("negative origins, crop and anisotropic scales", () => {
  for (const offset of [0, 20])
    expect(
      logical({ ...point, x: 200 + offset, y: 20 }, [
        {
          pixels: { x: offset, y: 5, w: 800, h: 900 },
          logical: box,
          sx: 2,
          sy: 3,
        },
      ]),
    ).toEqual({ x: -700, y: 5 });
});
