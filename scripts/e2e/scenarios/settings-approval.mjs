import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check, World } from '../lib.mjs';

export default async function settingsApproval() {
  const failures = [];
  for (const kind of ['file', 'folder', 'case', 'url', 'unicode', 'missing', 'ordinary', 'at']) {
    const w = new World('approval-' + kind);
    try {
      const folder = join(w.agentDir(), 'layer-data', 'numaru');
      mkdirSync(folder, {recursive:true});
      const file = join(folder, 'settings.json');
      const alias = join(w.work, 'local settings');
      if (kind !== 'missing') writeFileSync(file, '{}');
      symlinkSync(folder, alias, 'dir');
      symlinkSync(file, join(w.work, 'alias.json'));
      const path = {
        file:'alias.json', folder:'local settings/settings.json',
        case:process.platform === 'linux' ? file : join(folder, 'SETTINGS.json'),
        url:pathToFileURL(file).href, unicode:'local\u00a0settings/settings.json',
        missing:'local settings/settings.json', ordinary:'ordinary.txt', at:'@'+file,
      }[kind];
      const change = kind === 'unicode' ? {name:'edit',arguments:{path,oldText:'{}',newText:'{ }'}} : {name:'write',arguments:{path,content:'{ }'}};
      w.script([{toolCalls:[{name:'read',arguments:{path:file}}]}, {onTool:'^read$',toolCalls:[change]}]);
      const result = await w.ask('verify temporary settings policy');
      const last = w.modelLog().flatMap(r=>r.toolResults ?? []).at(-1);
      const value = existsSync(file) ? readFileSync(file,'utf8') : undefined;
      console.log(kind, result.code, last?.isError, last?.text?.slice(0,110), 'changed', value === '{ }');
      const valid = kind === 'at' ? value === '{}' && (last?.isError || existsSync(join(w.work,path))) : kind === 'ordinary' ? !last?.isError && existsSync(join(w.work,path)) :
        last?.isError && value === (kind === 'missing' ? undefined : '{}');
      if (result.code !== 0 || last?.toolName !== change.name || !valid) failures.push(kind);
    } finally {w.cleanup();}
  }
  check(failures.length === 0, 'settings policy: ' + failures.join(', '));
}
