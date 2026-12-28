// Drives numaru's real `screen` tool (src/screen, TypeScript) against the real Linux helper.
// Runs inside the test container: node tool.mjs <repo copy>
// One JSON object per line on standard input:
//   {id, call:{action,args}}  run the tool, answer {id,text,isError}
//   {stop:true}               the user's /screen-stop
//   {resume:true}             the user's /screen-resume
//   {id, asked:true}          answer {id, asked:[titles of the questions put to the user]}
//   {close:true}              end the session and exit
// The engine is replaced by the in-memory stand-in of the unit tests, with the default
// permission rules of a fresh installation. Limit consent to the compiled fixture
// and its explicit operations. Unrecognized prompts are always denied.
import { createInterface } from "node:readline";

const repo = process.argv[2];
const { createFake, text } = await import(repo + "/test/support/fake-api.ts");
const { guard } = await import(repo + "/src/guard/index.ts");
const { screen } = await import(repo + "/src/screen/index.ts");
const { launchers } = await import(repo + "/src/screen/backend.ts");
const { installPreset } = await import(repo + "/src/guard/preset.ts");

const fake = createFake(guard, {
  ...screen,
  settings: { schema: {}, defaults: { enabled: true } },
});
// The permission rules a fresh installation gets from `nmr setup`.
installPreset({ agentDir: fake.shared.agentDir() });
fake.hasUI = true;
await fake.fire("session_start", { reason: "startup" });
const asked = [];
const fixture = "linux:numaru-screen-testapp:e4a7d9d0472039ac";
const fixtureTitle = '"Numaru Test A"';
const ui = {
  ...fake.context().ui,
  hasUI: true,
  confirm: async (title, message) => {
    asked.push(title + " | " + message);
    if (title === "Start screen helper?")
      return message === [launch.file, ...launch.args].join(" ");
    if (title === "Capture once?")
      return message.startsWith(
        'App: "Numaru Screen Test" (' +
          fixture +
          ")\nUntrusted title: " +
          fixtureTitle +
          "\n",
      );
    if (title === "Share this capture with the model?")
      return message === "Untrusted title: " + fixtureTitle + " via read";
    if (title !== "Bring forward once?") return false;
    const [app, action, window, control] = message.split("\n");
    if (
      app !== "App: " + fixture + ' "Numaru Screen Test"' ||
      window !== "Untrusted window: " + fixtureTitle
    )
      return false;
    return (
      (action === "Action: click" &&
        control === 'Control: "push button" "Target"') ||
      (action === "Action: type" && control === 'Control: "text" "Field"')
    );
  },
  select: async (title) => {
    asked.push(title);
    return title.includes("\nVerified ID: " + fixture + "\n") &&
      title.includes('"Numaru Screen Test"')
      ? "this session only"
      : "refuse";
  },
  notify: () => {},
};
const context = (id) => ({
  ...fake.context(),
  ui,
  toolCallId: "call-" + id,
  update: () => {},
});
const launch = await launchers.linux(fake.shared.configRoot(), async () => {});
const say = (value) => process.stdout.write(JSON.stringify(value) + "\n");
say({ launcher: [launch.file, ...launch.args].join(" ") });

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.call) {
    void fake.tools
      .get("screen")
      .execute(message.call, context(message.id))
      .then((result) =>
        say({
          id: message.id,
          text: text(result),
          isError: result.isError === true,
        }),
      );
  } else if (message.stop) {
    void fake.commands.get("screen-stop").run("", { ...fake.context(), ui });
  } else if (message.resume) {
    await fake.commands.get("screen-resume").run("", { ...fake.context(), ui });
  } else if (message.asked) {
    say({ id: message.id, asked });
  } else if (message.close) {
    await fake.fire("session_shutdown", {});
    fake.dispose();
    process.exit(0);
  }
}
