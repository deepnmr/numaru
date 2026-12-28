export default function setup(api) {
  const numaru = api.use("numaru");
  api.registerTool({
    name: "upper_probe",
    description: "Exercise the numaru public API from a level 2 layer.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      const report = {
        apiVersion: numaru.apiVersion,
        provided: Object.keys(numaru),
        skipped: [],
      };
      for (const name of [
        "delegate",
        "todo",
        "goal",
        "memory",
        "sessions",
        "sessionModel",
      ]) {
        if (!numaru[name]) report.skipped.push(name);
      }
      if (numaru.delegate)
        report.delegate = await numaru.delegate.run([
          { prompt: "Reply with probe-child", title: "upper probe" },
        ]);
      if (numaru.todo) {
        const added = numaru.todo.append(["upper probe complete"]);
        for (const item of added) numaru.todo.set(item.id, "done");
        report.todo = numaru.todo.list();
      }
      if (numaru.goal) report.goal = numaru.goal.current() ?? null;
      if (numaru.memory) {
        numaru.memory.save({
          name: "upper-probe",
          description: "Upper API probe",
          body: "upper-probe-marker",
        });
        report.memory = numaru.memory.search("upper-probe-marker");
      }
      if (numaru.sessions) report.sessions = numaru.sessions.list();
      if (numaru.sessionModel) {
        const before = numaru.sessionModel.current();
        const known = numaru.sessionModel.list();
        if (known.length) await numaru.sessionModel.set(before ?? known[0]);
        let rejected = false;
        try {
          await numaru.sessionModel.set({
            provider: "upper-missing",
            id: "unknown-model",
          });
        } catch {
          rejected = true;
        }
        report.sessionModel = {
          before,
          after: numaru.sessionModel.current(),
          rejected,
          known: known.length,
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(report) }],
        details: report,
      };
    },
  });
}
