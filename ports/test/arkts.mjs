// Syntax screen only. The ArkUI struct is adapted for the TypeScript parser.
// This does not type-check SDK calls or replace hvigor / the Ark compiler.
import ts from 'typescript';
import fs from 'node:fs';
import path from 'node:path';
const dir=path.resolve(import.meta.dirname,'../harmony/entry/src/main/ets');
let count=0;
for(const name of fs.readdirSync(dir,{recursive:true}).filter(n=>n.endsWith('.ets'))){
  const src=fs.readFileSync(path.join(dir,name),'utf8').replace('struct Index','class Index');
  const f=ts.createSourceFile(name+'.ts',src,ts.ScriptTarget.Latest,true);
  for(const diag of f.parseDiagnostics){console.log(name,diag.messageText,diag.start);process.exitCode=1}
  count++;
}
console.log('ArkTS host source files screened:',count);
