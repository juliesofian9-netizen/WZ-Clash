import {build} from 'vite';
import path from 'node:path';
import fs from 'node:fs/promises';
const base=import.meta.dirname,root=path.resolve(base,'../..');
const outDir=path.join(base,'www'),shim=path.join(base,'compat.mjs');
await build({root,configFile:false,publicDir:false,base:'./',resolve:{alias:[
  {find:'node:crypto',replacement:shim},{find:'node:net',replacement:shim},
  {find:/^\.\/net\.mjs$/,replacement:shim}
]},define:{'process.env.NODE_ENV':'"production"'},build:{
  target:['chrome83','safari16'],outDir,emptyOutDir:true,cssCodeSplit:false,
  lib:{entry:path.join(base,'main.tsx'),name:'WZMobile',formats:['iife'],fileName:()=> 'wz.js',cssFileName:'wz'},
  rolldownOptions:{output:{codeSplitting:false}}
}});
await fs.writeFile(path.join(outDir,'index.html'),[
  '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">',
  '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src data:; base-uri \'none\'; form-action \'none\'; frame-src \'none\'; connect-src \'none\'">',
  '<title>WZ Clash</title><link rel="icon" href="data:,"><link rel="stylesheet" href="wz.css"></head><body><div id="root"></div><script src="wz.js"></script></body></html>'
].join(''));
