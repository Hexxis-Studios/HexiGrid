import crypto from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { importGuest } from './vm-library.mjs';
import { isVmSystem, normalizeVmRequirement, routeVmRequirement, VM_SETUP_SOURCES } from './vm-routing.mjs';

export async function handleVmRequest(req, res, {
  pathname, method, json, readBody, getState, authenticatedMemoryOwner,
  isHostRequest, vmHostOwner, addReceipt, saveState, vmRuntime, dataDir, now
}) {
  const state = getState();
  if (pathname === '/api/vms/requirements' && method === 'GET') {
    if (!authenticatedMemoryOwner(req)) return json(res,403,{error:'Sign in to manage application requirements.'});
    return json(res,200,{requirements:Array.isArray(state.settings.vmAppRequirements) ? state.settings.vmAppRequirements : []});
  }
  if (pathname === '/api/vms/requirements' && method === 'POST') {
    if (!isHostRequest(req) || !authenticatedMemoryOwner(req)) return json(res,403,{error:'Manage application requirements on the signed-in host.'});
    const workspace = state;
    const body = await readBody(req,32 * 1024);
    if (getState() !== workspace || !authenticatedMemoryOwner(req)) return json(res,403,{error:'Owner session changed.'});
    try {
      const value = normalizeVmRequirement(body);
      const records = Array.isArray(state.settings.vmAppRequirements) ? state.settings.vmAppRequirements : [];
      const sameName = records.find(item => item.name.toLocaleLowerCase() === value.name.toLocaleLowerCase());
      const editing = Object.hasOwn(body, 'id');
      const prior = editing ? records.find(item => item.id === body.id) : sameName;
      if (editing && !prior) return json(res,404,{error:'That application requirement was not found.'});
      if (editing && sameName && sameName !== prior) return json(res,409,{error:'An OS requirement already uses that application name.'});
      const requirement = prior ? {...prior,...value,updatedAt:now()} : {id:crypto.randomUUID(),...value,createdAt:now(),updatedAt:now()};
      state.settings.vmAppRequirements = prior ? records.map(item => item.id === prior.id ? requirement : item) : [...records,requirement];
      addReceipt({action:'vm:application-requirement',capability:'write_workspace',risk:'medium',status:'completed',detail:`Saved the ${requirement.os} requirement for ${requirement.name}.`});
      await saveState();
      return json(res,prior ? 200 : 201,{requirement});
    } catch(error) { return json(res,error.status || 400,{error:error.message}); }
  }
  const requirementDelete = pathname.match(/^\/api\/vms\/requirements\/([a-f0-9-]{36})$/);
  if (requirementDelete && method === 'DELETE') {
    if (!isHostRequest(req) || !authenticatedMemoryOwner(req)) return json(res,403,{error:'Manage application requirements on the signed-in host.'});
    const records = Array.isArray(state.settings.vmAppRequirements) ? state.settings.vmAppRequirements : [];
    const next = records.filter(item => item.id !== requirementDelete[1]);
    if (next.length === records.length) return json(res,404,{error:'That application requirement was not found.'});
    state.settings.vmAppRequirements = next;
    addReceipt({action:'vm:application-requirement:remove',capability:'write_workspace',risk:'medium',status:'completed',detail:'Removed one local application operating-system requirement.'});
    await saveState();
    return json(res,200,{removed:true});
  }
  if (pathname === '/api/vms/route' && method === 'POST') {
    if (!authenticatedMemoryOwner(req)) return json(res,403,{error:'Sign in to route an application to a virtual computer.'});
    const body = await readBody(req,16 * 1024);
    const requirement = (Array.isArray(state.settings.vmAppRequirements) ? state.settings.vmAppRequirements : []).find(item => item.id === body.requirementId);
    if (!requirement) return json(res,404,{error:'Save this application’s operating-system requirement first.'});
    const host = await vmRuntime.status();
    const guests = [...host.guests];
    if (host.hexosInstalled) guests.push({id:'hexos',name:'HexOS',os:'linux',running:host.running});
    const routed = routeVmRequirement(requirement,guests);
    return json(res,200,{requirement,...routed});
  }
  if (pathname === '/api/vms/status' && method === 'GET') {
    if (!authenticatedMemoryOwner(req)) return json(res, 403, { error: 'Sign in to view your virtual computers.' });
    return json(res, 200, { ...await vmRuntime.status(), setupSources: VM_SETUP_SOURCES });
  }
  if (pathname === '/api/vms/import' && method === 'POST') {
    if (!isHostRequest(req) || !authenticatedMemoryOwner(req)) return json(res, 403, { error:'Import images on the signed-in host.' });
    const workspace = state;
    const body = await readBody(req);
    const authorize = () => {
      if (getState() !== workspace || !authenticatedMemoryOwner(req)) throw Object.assign(new Error('Owner session changed.'), {status:403});
    };
    try {
      authorize();
      if (typeof body.imagePath !== 'string' || !/^[a-z]:[\\/]/i.test(body.imagePath)) throw new Error('Choose an image on a local Windows drive.');
      const guest = await importGuest(path.join(dataDir,'vms','library'), body.imagePath, body.os, authorize);
      addReceipt({action:'vm:import', capability:'write_workspace', risk:'high', status:'completed', detail:'Imported ' + guest.name});
      await saveState();
      return json(res, 201, {guest});
    } catch (error) { return json(res, error.status || 400, {error:error.message}); }
  }
  if (pathname === '/api/vms/upload' && method === 'POST') {
    if (!vmHostOwner(req)) return json(res, 403, { error:'Sign in on the host or through its private Tailscale address.' });
    const workspace = state;
    if (!/^application\/octet-stream(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) return json(res, 415, {error:'Send one ISO or QCOW2 file as an octet stream.'});
    const osName = String(req.headers['x-hexigrid-vm-os'] || '');
    if (!isVmSystem(osName)) return json(res, 400, {error:'Select a guest operating system.'});
    let filename = String(req.headers['x-hexigrid-vm-filename'] || '');
    try { filename = decodeURIComponent(filename); } catch { return json(res, 400, {error:'The image file name is invalid.'}); }
    if (!filename || filename.length > 240 || filename !== path.basename(filename) || /[\u0000-\u001f\u007f]/.test(filename)) return json(res, 400, {error:'The image file name is invalid.'});
    const extension = path.extname(filename).toLowerCase();
    if (!['.iso','.qcow2'].includes(extension)) return json(res, 400, {error:'Choose an ISO or QCOW2 image.'});
    if (osName === 'steamos' && extension !== '.qcow2') return json(res, 400, {error:'SteamOS VM import requires a bootable standalone QCOW2.'});
    const maxBytes = 20 * 1024 ** 3;
    const announcedBytes = Number(req.headers['content-length']);
    if (!Number.isSafeInteger(announcedBytes) || announcedBytes < 1 || announcedBytes > maxBytes) return json(res, announcedBytes > maxBytes ? 413 : 411, {error:'The image upload must include its size and be no larger than 20 GiB.'});
    const temporaryDirectory = path.join(dataDir,'vms','.imports');
    await fs.mkdir(temporaryDirectory,{recursive:true});
    const temporaryFile = path.join(temporaryDirectory,crypto.randomUUID()+extension);
    const authorize = () => {
      if (getState() !== workspace || !vmHostOwner(req)) throw Object.assign(new Error('Owner session changed.'),{status:403});
    };
    try {
      const storage = await fs.statfs(temporaryDirectory);
      if (storage.bavail * storage.bsize < announcedBytes + 1024 ** 3) return json(res,413,{error:'There is not enough free space to import this image safely.'});
      authorize();
      let bytes = 0;
      const limit = new Transform({transform(chunk, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > maxBytes) callback(Object.assign(new Error('The image upload exceeds 20 GiB.'),{status:413}));
        else callback(null,chunk);
      }});
      await pipeline(req,limit,createWriteStream(temporaryFile,{flags:'wx'}));
      if (bytes !== announcedBytes) throw Object.assign(new Error('The image upload was incomplete.'),{status:400});
      const guest = await importGuest(path.join(dataDir,'vms','library'),temporaryFile,osName,authorize,{moveSource:true,filename});
      addReceipt({action:'vm:import',capability:'write_workspace',risk:'high',status:'completed',detail:'Imported ' + guest.name});
      await saveState();
      return json(res,201,{guest});
    } catch (error) { return json(res,error.status || 400,{error:error.message}); }
    finally { await fs.rm(temporaryFile,{force:true}).catch(() => {}); }
  }
  const vmConfig = /^\/api\/vms\/(hexos|[a-f0-9-]{36})\/config$/.exec(pathname);
  if (vmConfig && method === 'POST') {
    if (!vmHostOwner(req)) return json(res,403,{error:'Sign in on the VM host to change its resources.'});
    const body = await readBody(req,16 * 1024);
    const result = await vmRuntime.configure(vmConfig[1],{resources:body.resources,authorize:() => !vmHostOwner(req)
      ? {denied:true,error:'Owner permissions changed before saving VM resources.'}
      : null});
    if (result.status === 200) {
      addReceipt({action:'vm:configure:' + vmConfig[1],capability:'write_workspace',risk:'medium',status:'completed',detail:'Saved CPU, memory, and virtual storage settings for VM ' + vmConfig[1] + '.'});
      await saveState();
    }
    return json(res,result.status,result.body);
  }
  const vmPower = /^\/api\/vms\/(hexos|[a-f0-9-]{36})\/(start|stop|force-stop|open)$/.exec(pathname);
  if (vmPower?.[2] === 'open' && method === 'POST') {
    if (!vmHostOwner(req)) return json(res, 403, {error:'Sign in to open the VM on its host.'});
    const result = await vmRuntime.open(vmPower[1], {authorize:() => !vmHostOwner(req)
      ? {denied:true,error:'Owner permissions changed.'} : null});
    if (result.status === 200) {
      addReceipt({action:'vm:open',capability:'run_tools',risk:'high',status:'completed',detail:'Opened VM ' + vmPower[1] + ' on its host.'});
      await saveState();
    }
    return json(res,result.status,result.body);
  }
  if (vmPower?.[2] === 'start' && method === 'POST') {
    if (!vmHostOwner(req)) return json(res, 403, { error: 'Sign in on the host or through its private Tailscale address.' });
    const vmId = vmPower[1];
    const result = await vmRuntime.start(vmId, {
      authorize: () => !vmHostOwner(req)
        ? { denied: true, error: 'Owner permissions changed before launch.' }
        : null
    });
    if (result.status !== 200) return json(res, result.status, result.body);
    addReceipt({ action:'vm:start', capability:'run_tools', risk:'high', status:'completed', detail:'Launched VM ' + vmId + '.' });
    await saveState();
    return json(res, result.status, result.body);
  }
  if (['stop', 'force-stop'].includes(vmPower?.[2]) && method === 'POST') {
    const body = await readBody(req);
    if (!vmHostOwner(req)) return json(res, 403, { error: 'Sign in on the host or through its private Tailscale address.' });
    const force = vmPower[2] === 'force-stop';
    if (force && body.confirmForce !== true) return json(res, 400, {error:'Confirm that unsaved guest work may be lost.'});
    const result = await vmRuntime.stop(vmPower[1], {
      force,
      authorize: () => !vmHostOwner(req)
        ? { denied: true, error: 'Owner permissions changed before shutdown.' }
        : null
    });
    if (result.status !== 202) return json(res, result.status, result.body);
    addReceipt({ action:'vm:' + vmPower[2], capability:'run_tools', risk:'high', status:'completed', detail:(force ? 'Requested forced power off for VM ' : 'Requested orderly shutdown of VM ') + vmPower[1] + '.' });
    await saveState();
    return json(res, result.status, result.body);
  }
}
