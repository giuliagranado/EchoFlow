import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {desktopSchema} from '../dist/desktop.js';
test('monitor commands validate IDs, cross-screen drag and required selection',()=>{
 for(const input of [{action:'select_monitor'},{action:'screenshot',monitor:-1},{action:'click',monitor:1.5,x:1,y:1},{action:'move',x:1,y:1,toMonitor:1}])assert.equal(desktopSchema.safeParse(input).success,false);
 for(const input of [{action:'list_monitors'},{action:'select_monitor',monitor:1},{action:'click',monitor:0,x:1,y:1},{action:'drag',monitor:0,x:1,y:1,toMonitor:1,toX:10,toY:10}])assert.equal(desktopSchema.safeParse(input).success,true);
});
test('Ubuntu portal worker routes frames and input independently across monitors',{skip:process.platform!=='linux'},()=>{
 execFileSync('python3',['-B','test/portal-monitors.py'],{stdio:'pipe'});
});
