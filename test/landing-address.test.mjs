import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
const source=await fs.readFile(new URL('../src/landingAddress.ts',import.meta.url),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {normalizeLandingAddress}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const draft={id:'',name:' Saved landing ',type:'socks5',server:'',port:1080,username:'saved-user',password:'saved-password',tls:false};
test('ISP paste retains colons in passwords and IPv6 addresses',()=>{
  const result=normalizeLandingAddress({...draft,server:'[2001:db8::3]:8081:fixture:secret:part'});
  assert.equal(result.server,'2001:db8::3');assert.equal(result.port,8081);
  assert.equal(result.username,'fixture');assert.equal(result.password,'secret:part');
});
test('pasting a full proxy URL normalizes on submit and keeps separate credentials when absent from URL',()=>{
  const result=normalizeLandingAddress({...draft,server:' https://proxy.example.test '});
  assert.equal(result.type,'http');assert.equal(result.tls,true);assert.equal(result.port,443);assert.equal(result.server,'proxy.example.test');
  assert.equal(result.username,'saved-user');assert.equal(result.password,'saved-password');assert.equal(result.name,'Saved landing');
});
test('SOCKS URI credentials and bracketed IPv6 endpoints normalize without splitting the IPv6 host',()=>{
  const result=normalizeLandingAddress({...draft,server:'socks5://user%40fixture:p%3Ass@[::1]:1088'});
  assert.equal(result.server,'::1');assert.equal(result.port,1088);assert.equal(result.username,'user@fixture');assert.equal(result.password,'p:ss');
  const short=normalizeLandingAddress({...draft,server:'[::1]:1089'});assert.equal(short.server,'::1');assert.equal(short.port,1089);
});
test('malformed proxy links return an error instead of silently saving a different destination',()=>{
  assert.throws(()=>normalizeLandingAddress({...draft,server:'https://proxy.example.test/path'}),/路径/);
  assert.throws(()=>normalizeLandingAddress({...draft,server:'socks5://invalid%zz@proxy.example.test:1080'}));
  assert.throws(()=>normalizeLandingAddress({...draft,server:'https://proxy.example.test:invalid'}));
});
