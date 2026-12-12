import test from 'node:test';
import assert from 'node:assert/strict';
import {applyMerge,applyScript,effectiveConfig,ruleLine} from '../electron/lib/enhancements.mjs';
import {encryptBackup,decryptBackup} from '../electron/lib/portable-backup.mjs';
import {config} from './helpers.mjs';

test('Merge supports nested DNS and prepend/append rules without mutating source',()=>{
  const base={rules:['MATCH,DIRECT'],dns:{enable:true,nameserver:['1.1.1.1']}};
  const out=applyMerge(base,'dns:\n  ipv6: false\nprepend-rules:\n  - DOMAIN-SUFFIX,example.test,REJECT\n');
  assert.deepEqual(out.rules,['DOMAIN-SUFFIX,example.test,REJECT','MATCH,DIRECT']);assert.equal(out.dns.enable,true);assert.equal(out.dns.ipv6,false);assert.deepEqual(base.rules,['MATCH,DIRECT']);
  assert.throws(()=>applyMerge(base,'__proto__: { polluted: true }'),/对象键/);assert.equal({}.polluted,undefined);
});
test('a Clash Verge Merge containing only comments leaves the configuration intact',()=>{
  const base={rules:['MATCH,DIRECT']};
  assert.deepEqual(applyMerge(base,'# Merge template\n\n# Add overrides below\n'),base);
  assert.throws(()=>applyMerge(base,'null'),/必须是对象/);
});
test('JavaScript enhancement is isolated, passes profileName, and enforces a deadline',async()=>{
  const out=await applyScript({rules:[]},'function main(config, profileName){ config.rules.push("MATCH,"+profileName); return config; }','DIRECT');assert.deepEqual(out.rules,['MATCH,DIRECT']);
  await assert.rejects(applyScript({},'function main(){ return process.env; }','test'),/脚本执行失败/);
  await assert.rejects(applyScript({},'function main(){ while(true){} }','test',{timeout:30}),/超时/);
  await assert.rejects(applyScript({},'function main(){ return 1; }','test'),/配置对象/);
});
test('merged subscriptions namespace duplicate nodes and keep each nested group link',async()=>{
  const base={id:'abcdef01',name:'Base',raw:config()},extra={id:'12345678',name:'Extra',raw:config()};
  const text=await effectiveConfig({profiles:[base,extra],activeId:base.id,enhancements:{mergedProfileIds:[extra.id]},customRules:[{type:'DOMAIN-SUFFIX',value:'example.test',target:'DIRECT'}]});
  assert.ok(text.includes('Extra · 123456 · 入口'));assert.ok(text.includes('DOMAIN-SUFFIX,example.test,DIRECT'));assert.equal(ruleLine({type:'MATCH',target:'DIRECT'}),'MATCH,DIRECT');
});
test('portable backup roundtrips across codecs and rejects wrong passwords or tampering',async()=>{
  const data={profiles:[{id:'abc',raw:config()}],settings:{mode:'rule'}};
  const encrypted=await encryptBackup(data,'test-passphrase');assert.ok(!encrypted.includes(Buffer.from('profiles')));assert.deepEqual(await decryptBackup(encrypted,'test-passphrase'),data);
  await assert.rejects(decryptBackup(encrypted,'wrong-password'),/密码错误|损坏/);const damaged=Buffer.from(encrypted);damaged[damaged.length-1]^=1;await assert.rejects(decryptBackup(damaged,'test-passphrase'),/损坏/);
});
