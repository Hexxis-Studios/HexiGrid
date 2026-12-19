import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { actDesktopUia, inspectDesktopUia, coordinateDesktopRequest, captureDesktopFrame, dispatchDesktopInput } from '../lib/desktop-bridge.mjs';

// Opt in only on an attended, idle dual-display desktop. Never emit a frame or field content.
test('native named button + click-to-type on both physical displays', {
  skip: process.platform !== 'win32' || process.env.HEXIGRID_DUAL_DISPLAY_TEST !== '1', timeout:130000
}, async t => {
  for (const index of [0,1]) {
    const host = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','Bypass','-File',
      fileURLToPath(new URL('./fixtures/desktop-monitor.ps1',import.meta.url)), String(index)], {windowsHide:false});
    const closed = once(host,'close');
    host.stderr.pipe(process.stderr, { end:false });
    t.diagnostic('test window '+host.pid);
    const lines = createInterface({input:host.stdout})[Symbol.asyncIterator]();
    const next = async () => (await lines.next()).value;
    const native = (cmd,args,opts) => {
      const file = args.indexOf('-InputPath');
      if (file >= 0) {
        const input = JSON.parse(readFileSync(args[file+1],'utf8'));
        if (input.target) {
          assert.equal(input.target.window.split(':')[0],String(host.pid));
          assert.equal(Number(input.target.window.split(':')[2]),info.handle);
        }
        if (input.windowHandle) assert.equal(input.windowHandle,info.handle);
      }
      const child=spawn(cmd,args,opts);
      t.diagnostic('native helper '+child.pid);
      return child;
    };
    let info;
    try {
      const ready=await next();
      assert.ok(ready,'test window did not get focus');
      info=JSON.parse(ready);
      assert.equal(info.pid,host.pid);
      assert.ok(info.count >= 2);
      const options = {linkId:'link-qa-'+host.pid,bridgeStartedAt:new Date().toISOString(),spawnFn:native};
      const inspect = await inspectDesktopUia(options);
      assert.ok(inspect.window?.name==='HexiGrid native test '+host.pid,inspect.reason || 'test window must be foreground');
      const edits=inspect.controls.filter(c=>c.controlType==='ControlType.Edit');
      assert.equal(edits.length,1,JSON.stringify(inspect.controls.map(c=>c.controlType)));
      const [edit]=edits;
      const receipt=await actDesktopUia({kind:'invoke',name:'Verify '+host.pid},options);
      assert.equal(receipt.dispatched,true,receipt.reason);
      assert.equal(await next(),'invoked');
      const bridge={startedAt:options.bridgeStartedAt,controlLeaseId:options.linkId};
      const run=(observe,fn)=>coordinateDesktopRequest({linkId:options.linkId,observe,authorize:()=>bridge},fn);
      const {bounds}=await run(true,()=>captureDesktopFrame({spawnFn:native}));
      const input=action=>run(false,authorize=>dispatchDesktopInput(action,{authorize,spawnFn:native}));
      const x=Math.round(edit.bounds.x+edit.bounds.width/2), y=Math.round(edit.bounds.y+edit.bounds.height/2);
      assert.equal(x<0,info.displayX<0);
      const move=await input({kind:'mouse.move',coordinateSpace:'frame',x:x-bounds.x,y:y-bounds.y});
      assert.equal(move.cursorAfter.x,x);
      assert.equal(move.cursorAfter.y,y);
      const click=await input({kind:'mouse.click',button:'left'});
      assert.equal(click.typingReady,true);
      await input({kind:'text.type',text:'test-'+host.pid});
      assert.equal(await next(),'typed');
      await assert.rejects(input({kind:'text.type',text:'blocked'}),{code:'DESKTOP_FOCUS_CHANGED'});
      t.diagnostic(JSON.stringify({pid:host.pid,displayX:info.displayX,x,y,invoked:true,typed:true}));
    } finally {
      if (host.exitCode===null) host.kill();
      await closed;
    }
  }
});
