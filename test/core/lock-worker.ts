// One contender of lock.test.ts: adds to a counter under the lock. Fails when somebody else is inside as well.
// Usage: lock-worker.ts <folder> <rounds> crash|hold
// "crash" leaves the lock of a process that is gone after every round; "hold" tells that it holds the lock and keeps it.
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withLockSync } from "../../src/core/lock.ts";

const [dir, rounds, mode] = process.argv.slice(2);
const at = (name: string) => join(dir!, name);
for (let round = 0; round < Number(rounds); round++) {
  withLockSync(
    at("lock"),
    () => {
      writeFileSync(at("inside"), "", { flag: "wx" });
      const before = Number(readFileSync(at("counter"), "utf8"));
      if (mode === "hold") {
        process.stdout.write("holding\n");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60_000);
      }
      writeFileSync(at("counter"), String(before + 1));
      rmSync(at("inside"));
      writeFileSync(at(`left-${process.pid}`), `999999 ${process.pid}-${round}`);
      renameSync(at(`left-${process.pid}`), at("lock"));
    },
    { waitMs: 20_000 },
  );
}
