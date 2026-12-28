import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function fakeEgo(home: string) {
  const bin = join(home, "bin");
  mkdirSync(bin);
  const log = join(home, "ego.jsonl");
  writeFileSync(
    join(bin, "ego-browser"),
    `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2))+'\\n');
if (process.env.NUMARU_FAKE_EGO_FAIL) process.exit(1);
const script = process.argv.at(-1);
console.error('NUMARU_RESULT:'+JSON.stringify(script.includes('const result =') ? {title:'Fake',url:'http://127.0.0.1/',elements:[{index:0,role:'button',name:'Change',inForm:false},{index:1,role:'textbox',name:'Name',value:'',inForm:true}]} : null));
`,
    { mode: 0o700 },
  );
  return { bin, commands: () => readFileSync(log, "utf8") };
}
