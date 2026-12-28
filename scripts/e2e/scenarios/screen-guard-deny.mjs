import {
  assert,
  setup,
  printRun,
  results,
  tree,
  permissions,
} from "../../../test/screen/engine.mjs";
export default async (w) => {
  const calls = await setup(w);
  for (const decision of ["deny", "ask", "off"]) {
    permissions(
      w,
      decision === "off"
        ? []
        : [{ tool: "bash", action: decision, match: "*" }],
    );
    w.settings({
      screen: { enabled: true },
      disabled: decision === "off" ? ["guard"] : [],
    });
    await printRun(w, [tree]);
    const r = results(w).at(-1);
    assert.ok(
      r?.isError &&
        r.text.includes(
          { deny: "ShellDenied", ask: "ConsentRequired", off: "guard" }[
            decision
          ],
        ),
      JSON.stringify(r),
    );
    assert.ok(!calls().includes("spawn"));
  }
  assert.equal(calls().filter((x) => x === "execute").length, 3);
};
