import os from 'node:os';
if(process.env.WZ_TEST_LOW_PRIORITY==='1'){
  try{os.setPriority(0,os.constants.priority.PRIORITY_BELOW_NORMAL);}catch{}
}
