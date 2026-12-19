import crypto from 'node:crypto';
import { constants as fsConstants, promises as fs } from 'node:fs';
import path from 'node:path';

export const MAX_LINK_WORKSPACE_FILE_BYTES = 1024 * 1024;
export const MAX_LINK_ATTACHMENT_BYTES = 6 * 1024 * 1024;
export const WORKSPACE_SEARCH_LIMITS = Object.freeze({ directories:80, files:80, bytes:8*1024*1024, results:40, depth:7, fileBytes:512*1024 });
const SEARCH_EXTENSIONS = new Set(['.c','.cc','.cpp','.cs','.css','.csv','.go','.h','.hh','.hpp','.htm','.html','.java','.js','.jsx','.json','.md','.mdx','.mjs','.py','.rst','.rs','.sh','.sql','.svg','.toml','.ts','.tsx','.txt','.xml','.yaml','.yml']);
const DOCUMENT_EXTENSIONS = new Set(['.docx','.pdf','.pptx','.xlsx']);
const MAX_DOCUMENT_TEXT_BYTES = 1024 * 1024;
const MAX_OOXML_ARCHIVE_FILES = 2048;
const MAX_OOXML_UNCOMPRESSED_BYTES = 12 * 1024 * 1024;
const MAX_PDF_PAGES = 300;
const MAX_DOCX_PARAGRAPHS = 20000;
const MAX_PRESENTATION_SLIDES = 300;
const MAX_SPREADSHEET_SHEETS = 300;
const OOXML_MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const OOXML_DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const OOXML_DOCUMENT_REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const OOXML_PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const BLOCKED_SEARCH_SEGMENTS = new Set(['.agents','.aws','.codex','.config','.firebase','.git','.gnupg','.ssh','agents','backup','backups','build','cache','coverage','credentials','data','dist','logs','node_modules','runtime','secrets','storage','tmp']);
const BLOCKED_SEARCH_FILENAME = /^(?:\.env|.*(?:secret|credential|private[-_]?key|service[-_]?account|firebase-adminsdk)|(?:package|npm|pnpm|yarn|bun)[-_.]?lock)/i;
const SEARCH_STOP_WORDS = new Set(['about','after','also','and','are','been','before','being','between','could','does','from','have','into','just','more','most','that','the','their','them','then','there','these','they','this','those','through','what','when','where','which','with','would','your']);
const BLOCKED_DIRECTORIES = new Set([
  '.agents', '.aws', '.azure', '.codex', '.config', '.firebase', '.git', '.gnupg', '.ssh',
  'credentials', 'data', 'node_modules', 'secrets'
]);
const BLOCKED_FILES = new Set([
  '.netrc', '.npmrc', '.pypirc', 'credentials', 'id_ed25519', 'id_rsa'
]);
const BLOCKED_EXTENSIONS = new Set(['.db', '.jks', '.kdbx', '.key', '.pem', '.p12', '.pfx', '.sqlite', '.sqlite3']);
import { resourceCoordinator } from './resource-coordinator.mjs';
const exclusiveWrite = resourceCoordinator();
const failure = (message, status = 400, code = 'workspace_request_invalid') => Object.assign(new Error(message), { status, code });
const hash = (data) => crypto.createHash('sha256').update(data).digest('hex');

export async function openAgentAttachment(rootPath, relativePath) {
  const root = await realRoot(rootPath);
  const target = await walkExisting(root, parseRelative(relativePath));
  const handle = await fs.open(target.path, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw failure('Choose a saved attachment.');
    return { handle, size: stat.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function attachmentDigest(handle) {
  const checksum = crypto.createHash('sha256');
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) checksum.update(chunk);
  return checksum.digest('hex');
}

// Profile attachments are immutable. Only a trusted Dimension caller can select
// revision-checked replacement and commit the last chunk in the same write lock.
export async function stageAgentAttachment(rootPath, relativePath, { uploadKey, size, digest, offset, bytes, assertCurrent, validateChunk, asset }) {
  const root = await realRoot(rootPath);
  const names = parseRelative(relativePath);
  const parent = await walkExisting(root, names.slice(0, -1), { createDirectories: true });
  const target = path.join(parent.path, names.at(-1));
  const stage = path.join(parent.path, `.hexigrid-upload-${hash(uploadKey)}.tmp`);
  return withWriteLock(target, async () => {
    assertCurrent();
    const checkTarget = async () => {
      const existing = await openAgentAttachment(rootPath, relativePath).catch(error => {
        if (error.code !== 'workspace_path_missing' && error.code !== 'ENOENT') throw error;
      });
      try {
        if (!asset) {
          if (!existing) return false;
          if (existing.size !== size || await attachmentDigest(existing.handle) !== digest) throw failure('An attachment with different bytes already exists.', 409);
          return true;
        }
        if (!asset.expectedSha256) {
          if (existing) throw failure('The file already exists; use its current SHA-256 to replace it.', 409, 'workspace_file_exists');
        } else if (!existing || existing.size > asset.maxBytes || await attachmentDigest(existing.handle) !== asset.expectedSha256) {
          throw failure('The file changed; read it again before replacing it.', 409, 'workspace_file_changed');
        }
      } finally { await existing?.handle.close(); }
    };
    if (!asset && await checkTarget()) return { offset: size };
    if (asset && offset === 0 && bytes.length < size) await checkTarget();
    let stat = await fs.lstat(stage).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw failure('The upload staging file is invalid.', 409);
    if (asset && offset === 0 && stat) {
      assertCurrent();
      await fs.unlink(stage);
      stat = null;
    }
    let written = stat?.size || 0;
    if (offset !== undefined) {
      if (offset !== written) {
        if (asset) throw failure('Unexpected upload offset. Restart at byte zero or continue from the returned offset.', 409);
        return { offset: written };
      }
      const storage = await fs.statfs(parent.path);
      if (size - written > storage.bavail * storage.bsize) throw failure('There is not enough free space to finish this upload.', 507);
      assertCurrent();
      const flags = fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW || 0) |
        (stat ? fsConstants.O_APPEND : fsConstants.O_CREAT | fsConstants.O_EXCL);
      const handle = await fs.open(stage, flags, 0o600);
      try {
        await handle.writeFile(bytes);
        written += bytes.length;
        if (asset && written === size) await handle.sync();
      } finally { await handle.close(); }
      if (!asset || written !== size) return { offset: written };
    }
    if (written !== size) throw failure('Finish uploading the attachment before saving its record.', 409);
    try {
      const handle = await fs.open(stage, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
      try {
        const checksum = crypto.createHash('sha256');
        let tail = '';
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          assertCurrent();
          checksum.update(chunk);
          if (!asset) tail = validateChunk(tail, chunk);
        }
        if ((await handle.stat()).size !== size || checksum.digest('hex') !== digest) {
          throw failure('The uploaded bytes did not match. Start the upload again.', 409);
        }
      } finally { await handle.close(); }
      assertInside(root, await fs.realpath(parent.path));
      if (asset) await checkTarget();
      assertCurrent();
      if (asset?.expectedSha256) await fs.rename(stage, target);
      else await fs.link(stage, target);
      return { offset: size };
    } finally { await fs.rm(stage, { force: true }); }
  });
}

function blockedSegment(segment, isDirectory = false) {
  const lower = segment.toLowerCase();
  if (lower.startsWith('.hexigrid-upload-')) return true;
  if (BLOCKED_DIRECTORIES.has(lower)) return true;
  if (!isDirectory && (BLOCKED_FILES.has(lower) || lower.startsWith('.env') || BLOCKED_EXTENSIONS.has(path.extname(lower)))) return true;
  if (!isDirectory && (/^service-account.*\.json$/.test(lower) || /^firebase-adminsdk.*\.json$/.test(lower))) return true;
  return false;
}

function parseRelative(relativePath, { allowRoot = false, allowPrivatePaths = false } = {}) {
  if (typeof relativePath !== 'string' || relativePath.length > 4096 || relativePath.includes('\0') || relativePath.includes('\\') || path.posix.isAbsolute(relativePath) || /^[a-zA-Z]:/.test(relativePath)) {
    throw failure('Use a project-relative path with forward slashes.');
  }
  const value = relativePath.trim();
  if (!value || value === '.') {
    if (allowRoot) return [];
    throw failure('A file path is required.');
  }
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes(':'))) throw failure('The workspace path is invalid.');
  for (const [index, segment] of segments.entries()) {
    if (!allowPrivatePaths && blockedSegment(segment, index < segments.length - 1)) throw failure('This path is outside the agent-accessible project files.');
  }
  return segments;
}

function assertInside(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw failure('The workspace path escapes the owner-approved project.', 403, 'workspace_path_denied');
}

async function realRoot(rootPath) {
  try { return await fs.realpath(rootPath); }
  catch { throw failure('The owner-approved project workspace is unavailable.', 503, 'workspace_unavailable'); }
}

async function walkExisting(root, segments, { allowMissingFinal = false, createDirectories = false } = {}) {
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let entry;
    try { entry = await fs.lstat(current); }
    catch (error) {
      if (createDirectories && error.code === 'ENOENT') {
        try { await fs.mkdir(current); } catch (mkdirError) { if (mkdirError.code !== 'EEXIST') throw mkdirError; }
        entry = await fs.lstat(current);
      } else {
        if (allowMissingFinal && index === segments.length - 1 && error.code === 'ENOENT') return { path: current, exists: false };
        if (error.code === 'ENOENT') throw failure('That project path does not exist.', 404, 'workspace_path_missing');
        throw error;
      }
    }
    if (entry.isSymbolicLink()) throw failure('Symbolic links are not accessible through the project door.', 403, 'workspace_symlink_denied');
    const real = await fs.realpath(current);
    assertInside(root, real);
    if (index < segments.length - 1 && !entry.isDirectory()) throw failure('A parent path is not a directory.', 400, 'workspace_path_not_directory');
    current = real;
  }
  return { path: current, exists: true };
}

function decodeText(buffer) {
  if (buffer.includes(0)) throw failure('Binary files are not available through the text workspace door.', 415, 'workspace_binary_denied');
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw failure('Only valid UTF-8 text files are available through the workspace door.', 415, 'workspace_text_denied'); }
}

function workspaceExtension(relativePath) { return path.posix.extname(String(relativePath).toLowerCase()); }

function pdfTextLines(items) {
  const lines=[];
  let line='';
  for (const item of items) {
    const value=typeof item?.str==='string'?item.str.trim():'';
    if (value) line+=`${line?' ':''}${value}`;
    if (item?.hasEOL && line) { lines.push(line); line=''; }
  }
  if (line) lines.push(line);
  return lines;
}

async function extractPdf(buffer) {
  if (buffer.length<5 || buffer.subarray(0,5).toString('ascii')!=='%PDF-') throw failure('This PDF file has an invalid header.',415,'workspace_document_invalid');
  let task;
  try {
    const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
    task=pdfjs.getDocument({data:new Uint8Array(buffer),isEvalSupported:false,useWorkerFetch:false,stopAtErrors:true,verbosity:0});
    const document=await task.promise;
    const sections=[],blocks=[];
    let displayLine=1,textBytes=0,truncated=document.numPages>MAX_PDF_PAGES;
    for (let pageNumber=1;pageNumber<=Math.min(document.numPages,MAX_PDF_PAGES);pageNumber++) {
      const page=await document.getPage(pageNumber);
      const content=await page.getTextContent();
      const lines=pdfTextLines(content.items||[]);
      page.cleanup();
      if (!lines.length) continue;
      const pageText=lines.join('\n');
      const block=`[PDF page ${pageNumber}]\n${pageText}`;
      const blockBytes=Buffer.byteLength(block,'utf8')+2;
      if (textBytes+blockBytes>MAX_DOCUMENT_TEXT_BYTES) { truncated=true; break; }
      sections.push({location:`page ${pageNumber}`,text:pageText,displayLine:displayLine+1});
      blocks.push(block);
      displayLine+=block.split('\n').length+1;
      textBytes+=blockBytes;
    }
    return {text:blocks.join('\n\n')||'[No selectable text found in this PDF.]',sections,truncated,documentType:'pdf',emptyReason:sections.length?'':'No selectable text found. Image-only pages are not OCR-scanned.'};
  } catch (error) {
    if (error?.status) throw error;
    throw failure('This PDF could not be read. It may be damaged, password-protected, or unsupported.',415,'workspace_document_invalid');
  } finally { if (task) await task.destroy().catch(()=>{}); }
}

async function loadOoxmlArchive(buffer, label) {
  if (buffer.length<4 || buffer[0]!==0x50 || buffer[1]!==0x4b) throw failure(`This ${label} file is not a valid Office archive.`,415,'workspace_document_invalid');
  const {default:JSZip}=await import('jszip');
  const archive=await JSZip.loadAsync(buffer,{checkCRC32:false,createFolders:false});
  const entries=Object.values(archive.files);
  if (entries.length>MAX_OOXML_ARCHIVE_FILES) throw failure(`This ${label} file contains too many archive entries.`,413,'workspace_document_too_complex');
  let expandedBytes=0;
  for (const entry of entries) {
    if (entry.dir) continue;
    const declared=entry._data?.uncompressedSize;
    if (!Number.isSafeInteger(declared) || declared<0 || declared>MAX_OOXML_UNCOMPRESSED_BYTES) throw failure(`This ${label} file exceeds the safe extraction limit.`,413,'workspace_document_too_complex');
    expandedBytes+=declared;
    if (expandedBytes>MAX_OOXML_UNCOMPRESSED_BYTES) throw failure(`This ${label} file exceeds the safe extraction limit.`,413,'workspace_document_too_complex');
  }
  return archive;
}

let xmlParserModule;
async function readOoxmlXml(archive, entryPath, budget) {
  const entry=archive.file(entryPath);
  if (!entry || entry.dir) return null;
  const bytes=await entry.async('uint8array');
  budget.bytes+=bytes.byteLength;
  if (budget.bytes>MAX_OOXML_UNCOMPRESSED_BYTES) throw failure('This Office document exceeds the safe extraction limit.',413,'workspace_document_too_complex');
  let source;
  try { source=new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
  catch { throw failure('This Office document contains unsupported XML encoding.',415,'workspace_document_invalid'); }
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(source)) throw failure('This Office document contains prohibited XML declarations.',415,'workspace_document_invalid');
  try {
    xmlParserModule ||= import('@xmldom/xmldom');
    const {DOMParser}=await xmlParserModule;
    let parseError=false;
    const parser=new DOMParser({errorHandler:{warning:()=>{parseError=true;},error:()=>{parseError=true;},fatalError:()=>{parseError=true;}}});
    const document=parser.parseFromString(source,'text/xml');
    if (parseError || !document.documentElement || document.getElementsByTagName('parsererror').length) throw new Error('Malformed XML');
    return document;
  } catch (error) {
    if (error?.status) throw error;
    throw failure('This Office document contains invalid or unsupported XML.',415,'workspace_document_invalid');
  }
}

function elementsByNamespace(node, namespace, localName) {
  return node?.getElementsByTagNameNS(namespace,localName) || [];
}

function firstElementByNamespace(node, namespace, localName) {
  return elementsByNamespace(node,namespace,localName).item(0) || null;
}

function childElementsByNamespace(node, namespace, localName) {
  return Array.from(node?.childNodes || []).filter(child=>child.nodeType===1 && child.namespaceURI===namespace && child.localName===localName);
}

function collapseDocumentText(value) { return String(value||'').replace(/\s+/gu,' ').trim(); }

function assembleDocument(documentType, rawSections, emptyText, emptyReason) {
  const sections=[],blocks=[];
  let displayLine=1,textBytes=0,truncated=rawSections.length>MAX_DOCX_PARAGRAPHS;
  for (const raw of rawSections.slice(0,MAX_DOCX_PARAGRAPHS)) {
    const text=collapseDocumentText(raw.text);
    if (!text) continue;
    const block=`[${raw.heading}]\n${text}`;
    const blockBytes=Buffer.byteLength(block,'utf8')+2;
    if (textBytes+blockBytes>MAX_DOCUMENT_TEXT_BYTES) { truncated=true; break; }
    sections.push({location:raw.location,text,displayLine:displayLine+1});
    blocks.push(block);
    displayLine+=block.split('\n').length+1;
    textBytes+=blockBytes;
  }
  return {text:blocks.join('\n\n')||emptyText,sections,truncated,documentType,emptyReason:sections.length?'':emptyReason};
}

async function extractDocx(buffer) {
  try {
    const [{default:mammoth},archive]=await Promise.all([import('mammoth'),loadOoxmlArchive(buffer,'Word document')]);
    if (!archive.file('word/document.xml')) throw failure('This file does not contain a Word document body.',415,'workspace_document_invalid');
    const extracted=await mammoth.extractRawText({buffer});
    const paragraphs=String(extracted.value||'').split(/\r?\n+/).map(value=>value.trim()).filter(Boolean);
    return assembleDocument('docx',paragraphs.map((text,index)=>({heading:`Word paragraph ${index+1}`,location:`paragraph ${index+1}`,text})),'[No readable paragraphs found in this Word document.]','No readable paragraphs found.');
  } catch (error) {
    if (error?.status) throw error;
    throw failure('This Word document could not be read safely. It may be damaged, encrypted, or unsupported.',415,'workspace_document_invalid');
  }
}

async function extractPptx(buffer) {
  try {
    const archive=await loadOoxmlArchive(buffer,'PowerPoint presentation');
    const slideFiles=Object.keys(archive.files).map(name=>({name,match:name.match(/^ppt\/slides\/slide(\d+)\.xml$/)})).filter(item=>item.match).sort((a,b)=>Number(a.match[1])-Number(b.match[1]));
    if (!slideFiles.length) throw failure('This file does not contain readable presentation slides.',415,'workspace_document_invalid');
    const budget={bytes:0},rawSections=[];
    let truncated=slideFiles.length>MAX_PRESENTATION_SLIDES;
    for (const {name,match} of slideFiles.slice(0,MAX_PRESENTATION_SLIDES)) {
      const slideNumber=Number(match[1]);
      const xml=await readOoxmlXml(archive,name,budget);
      if (!xml) continue;
      const paragraphs=elementsByNamespace(xml,OOXML_DRAWING_NS,'p');
      for (let index=0;index<paragraphs.length;index++) {
        const text=Array.from(elementsByNamespace(paragraphs.item(index),OOXML_DRAWING_NS,'t')).map(node=>node.textContent||'').join('');
        if (!collapseDocumentText(text)) continue;
        const location=`slide ${slideNumber} paragraph ${index+1}`;
        rawSections.push({heading:`Presentation ${location}`,location,text});
        if (rawSections.length>MAX_DOCX_PARAGRAPHS) { truncated=true; break; }
      }
      if (rawSections.length>MAX_DOCX_PARAGRAPHS) break;
    }
    const result=assembleDocument('pptx',rawSections,'[No readable text found in this presentation.]','No readable slide text found.');
    result.truncated ||= truncated;
    return result;
  } catch (error) {
    if (error?.status) throw error;
    throw failure('This presentation could not be read safely. It may be damaged, encrypted, or unsupported.',415,'workspace_document_invalid');
  }
}

function safeWorksheetPath(target) {
  const value=String(target||'').replaceAll('\\','/');
  if (!value || value.includes('\0') || value.split('/').includes('..')) return null;
  const relative=value.replace(/^\/+/, '');
  const packagePath=path.posix.normalize(relative.startsWith('xl/')?relative:path.posix.join('xl',relative));
  return /^xl\/worksheets\/sheet\d+\.xml$/.test(packagePath)?packagePath:null;
}

async function extractXlsx(buffer) {
  try {
    const archive=await loadOoxmlArchive(buffer,'Excel workbook');
    const budget={bytes:0};
    const workbook=await readOoxmlXml(archive,'xl/workbook.xml',budget);
    const relationships=await readOoxmlXml(archive,'xl/_rels/workbook.xml.rels',budget);
    if (!workbook || !relationships) throw failure('This file does not contain a readable workbook index.',415,'workspace_document_invalid');
    const relationshipMap=new Map();
    for (const relation of Array.from(elementsByNamespace(relationships,OOXML_PACKAGE_REL_NS,'Relationship'))) {
      if (String(relation.getAttribute('TargetMode')||'').toLowerCase()==='external') continue;
      if (!String(relation.getAttribute('Type')||'').endsWith('/worksheet')) continue;
      const id=relation.getAttribute('Id'),target=safeWorksheetPath(relation.getAttribute('Target'));
      if (id && target) relationshipMap.set(id,target);
    }
    const sharedStrings=[];
    if (archive.file('xl/sharedStrings.xml')) {
      const sharedXml=await readOoxmlXml(archive,'xl/sharedStrings.xml',budget);
      if (sharedXml) {
        for (const item of Array.from(elementsByNamespace(sharedXml,OOXML_MAIN_NS,'si'))) {
          const text=Array.from(elementsByNamespace(item,OOXML_MAIN_NS,'t')).filter(node=>!node.parentNode || node.parentNode.localName!=='rPh').map(node=>node.textContent||'').join('');
          sharedStrings.push(text);
          if (sharedStrings.length>100000) throw failure('This workbook contains too many shared strings to preview safely.',413,'workspace_document_too_complex');
        }
      }
    }
    const sheets=elementsByNamespace(workbook,OOXML_MAIN_NS,'sheet');
    const rawSections=[];
    let truncated=sheets.length>MAX_SPREADSHEET_SHEETS;
    for (const sheet of Array.from(sheets).slice(0,MAX_SPREADSHEET_SHEETS)) {
      const relationshipId=sheet.getAttributeNS(OOXML_DOCUMENT_REL_NS,'id');
      const worksheetPath=relationshipMap.get(relationshipId);
      if (!worksheetPath) { truncated=true; continue; }
      const worksheet=await readOoxmlXml(archive,worksheetPath,budget);
      if (!worksheet) { truncated=true; continue; }
      const sheetName=String(sheet.getAttribute('name')||'Sheet').slice(0,120);
      const rows=elementsByNamespace(worksheet,OOXML_MAIN_NS,'row');
      for (let rowIndex=0;rowIndex<rows.length;rowIndex++) {
        const row=rows.item(rowIndex),rowNumber=String(row.getAttribute('r')||rowIndex+1).slice(0,16);
        const values=[];
        for (const cell of childElementsByNamespace(row,OOXML_MAIN_NS,'c')) {
          const reference=String(cell.getAttribute('r')||'').slice(0,16);
          if (!reference) continue;
          const cellType=cell.getAttribute('t');
          const valueNode=firstElementByNamespace(cell,OOXML_MAIN_NS,'v');
          const formulaNode=firstElementByNamespace(cell,OOXML_MAIN_NS,'f');
          let value=valueNode?.textContent||'';
          if (cellType==='s') {
            const index=Number(value);
            value=Number.isSafeInteger(index)&&index>=0?sharedStrings[index]??'':'';
          } else if (cellType==='inlineStr') {
            value=Array.from(elementsByNamespace(cell,OOXML_MAIN_NS,'t')).map(node=>node.textContent||'').join('');
          } else if (cellType==='b') value=value==='1'?'true':value==='0'?'false':value;
          const formula=collapseDocumentText(formulaNode?.textContent||'');
          if (formula) value=value?`${value} [formula =${formula}]`:`=${formula} [cached value unavailable]`;
          value=collapseDocumentText(value);
          if (value) values.push(`${reference}: ${value}`);
        }
        if (!values.length) continue;
        const location=`sheet ${JSON.stringify(sheetName)} row ${rowNumber}`;
        rawSections.push({heading:`Spreadsheet ${location}`,location,text:values.join(' | ')});
        if (rawSections.length>MAX_DOCX_PARAGRAPHS) { truncated=true; break; }
      }
      if (rawSections.length>MAX_DOCX_PARAGRAPHS) break;
    }
    const result=assembleDocument('xlsx',rawSections,'[No readable cell values found in this workbook.]','No readable worksheet values found.');
    result.truncated ||= truncated;
    return result;
  } catch (error) {
    if (error?.status) throw error;
    throw failure('This workbook could not be read safely. It may be damaged, encrypted, or unsupported.',415,'workspace_document_invalid');
  }
}

function withWriteLock(key,operation) {
  return exclusiveWrite(process.platform==='win32'?key.toLowerCase():key,operation);
}

export async function listAgentLinkWorkspace(rootPath, relativePath = '.', { revisions = false, includeLargeFile, page } = {}) {
  const root = await realRoot(rootPath);
  const segments = parseRelative(relativePath, { allowRoot: true });
  const resolved = segments.length ? await walkExisting(root, segments) : { path: root, exists: true };
  const directory = await fs.lstat(resolved.path);
  if (!directory.isDirectory()) throw failure('The selected project path is not a directory.', 400, 'workspace_path_not_directory');
  const entries = await fs.readdir(resolved.path, { withFileTypes: true });
  const result = [];
  // Trusted owner listings can continue after the last returned name. The cursor
  // is compared only, never resolved as a path. Break collation ties consistently.
  const compare = (a, b) => a.localeCompare(b) || (a < b ? -1 : a > b ? 1 : 0);
  for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
    if (page?.after && compare(entry.name, page.after) <= 0) continue;
    if (entry.isSymbolicLink() || entry.name.startsWith('.hexigrid-write-') || blockedSegment(entry.name, entry.isDirectory())) continue;
    if (page && !page.accept(entry.name, entry.isDirectory())) continue;
    const itemPath = path.join(resolved.path, entry.name);
    try {
      const info = await fs.lstat(itemPath);
      if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) continue;
      if (!info.isDirectory() && info.size > MAX_LINK_WORKSPACE_FILE_BYTES && !includeLargeFile?.(entry.name, info.size)) continue;
      if (result.length === 500) return { path: segments.join('/'), entries: result, truncated: true, nextAfter: result.at(-1).name };
      const type=info.isDirectory()?'directory':DOCUMENT_EXTENSIONS.has(workspaceExtension(entry.name))?'document-file':'text-file';
      result.push({ name: entry.name, type, size: info.isFile() ? info.size : null,
        ...(revisions && info.isFile() && { revision: [info.mtimeMs, info.ctimeMs, info.ino] }) });
      if (!page && result.length >= 500) break;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { path: segments.join('/'), entries: result, truncated: !page && result.length >= 500 };
}

// Options are supplied only by trusted callers. Never forward Link request flags
// here: the human editor uses its own private workspace; scoped Links keep defaults.
export async function readAgentLinkWorkspaceFile(rootPath, relativePath, options = {}) {
  const segments = parseRelative(relativePath, options);
  const root = await realRoot(rootPath);
  const resolved = await walkExisting(root, segments);
  const info = await fs.lstat(resolved.path);
  if (!info.isFile()) throw failure('The selected project path is not a regular file.', 400, 'workspace_path_not_file');
  const maxBytes = options.asAttachment === true ? MAX_LINK_ATTACHMENT_BYTES : MAX_LINK_WORKSPACE_FILE_BYTES;
  if (info.size > maxBytes) throw failure(`Files are limited to ${maxBytes} bytes.`, 413, 'workspace_file_too_large');
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  const handle = await fs.open(resolved.path, flags);
  try {
    const buffer = await handle.readFile();
    if (buffer.length > maxBytes) throw failure(`Files are limited to ${maxBytes} bytes.`, 413, 'workspace_file_too_large');
    if (options.asAttachment === true) return buffer;
    const extension=workspaceExtension(segments.at(-1));
    const document=extension==='.pdf'?await extractPdf(buffer):extension==='.docx'?await extractDocx(buffer):extension==='.pptx'?await extractPptx(buffer):extension==='.xlsx'?await extractXlsx(buffer):null;
    const text=document?.text??decodeText(buffer);
    return { path: segments.join('/'), text, size: buffer.length, sha256: hash(buffer), ...(document?{documentType:document.documentType,sections:document.sections,truncated:document.truncated,emptyReason:document.emptyReason}: {}) };
  } finally { await handle.close(); }
}

function searchableWorkspacePath(relativePath) {
  const segments=parseRelative(relativePath);
  if (!segments.length || segments.some(segment=>segment.startsWith('.')||BLOCKED_SEARCH_SEGMENTS.has(segment.toLowerCase()))) return false;
  const filename=segments.at(-1).toLowerCase();
  const extension=path.posix.extname(filename);
  return !BLOCKED_SEARCH_FILENAME.test(filename) && (SEARCH_EXTENSIONS.has(extension) || DOCUMENT_EXTENSIONS.has(extension));
}

export function normalizeAgentWorkspaceFiles(paths) {
  if (!Array.isArray(paths) || paths.length > 1000) throw failure('Provide up to 1,000 project-relative file paths.');
  const result=[];
  for (const raw of paths) {
    if (typeof raw !== 'string') throw failure('Workspace file scopes must be project file paths.');
    const value=raw.trim();
    if (!value) continue;
    if (!searchableWorkspacePath(value)) throw failure('Workspace context accepts readable project text, PDF, Word, PowerPoint, and Excel files; private and generated paths are excluded.',403,'workspace_scope_denied');
    const normalized=parseRelative(value).join('/');
    if (!result.includes(normalized)) result.push(normalized);
  }
  return result;
}

const compareWorkspaceMatches = (a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line;

function scoreWorkspaceLine(normalized, phrase, terms) {
  if (!terms.length) return Number(normalized.includes(phrase));
  const hits = terms.filter(term => normalized.includes(term));
  if (!hits.length) return 0;
  const words = new Set(normalized.match(/[\p{L}\p{N}_-]+/gu) || []);
  return hits.length * 2 + hits.filter(term => words.has(term)).length + (normalized.includes(phrase) ? terms.length * 2 : 0);
}

function matchSourceLine(text, terms) {
  if (text.length <= 220) return text;
  const folded = text.toLocaleLowerCase();
  const anchor = terms.map(term => ({ term, offset: folded.indexOf(term) }))
    .filter(hit => hit.offset >= 0).sort((a, b) => b.term.length - a.term.length || a.offset - b.offset)[0];
  const start = Math.max(0, (anchor?.offset ?? 0) - 60);
  const end = Math.min(text.length, start + 218);
  return `${start ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

export async function searchAgentLinkWorkspace(rootPath, { query, allowedPaths = null, mode = 'phrase', resultLimit = WORKSPACE_SEARCH_LIMITS.results } = {}) {
  return searchWorkspace(rootPath, { query, allowedPaths, mode, resultLimit });
}

async function searchWorkspace(rootPath, { query, allowedPaths, mode, resultLimit, preferredPaths = new Map(), contextQuery = '' }) {
  const phrase=typeof query==='string'?query.trim():'';
  if (phrase.length < 2 || phrase.length > 240) throw failure('Search text must be between 2 and 240 characters.');
  if (!['phrase','terms'].includes(mode)) throw failure('Choose phrase or terms search mode.');
  const limit=Number.isSafeInteger(resultLimit)?Math.max(1,Math.min(WORKSPACE_SEARCH_LIMITS.results,resultLimit)):WORKSPACE_SEARCH_LIMITS.results;
  const scoped=allowedPaths===null?null:normalizeAgentWorkspaceFiles(allowedPaths);
  const paths=[];
  let scannedDirectories=0, truncated=Boolean(scoped&&scoped.length>WORKSPACE_SEARCH_LIMITS.files);
  if (scoped) {
    if (preferredPaths.size) {
      paths.push(...[...preferredPaths.keys(), ...scoped.filter(relative => !preferredPaths.has(relative))].slice(0,WORKSPACE_SEARCH_LIMITS.files));
    } else if (mode === 'terms' && scoped.length > WORKSPACE_SEARCH_LIMITS.files) {
      const folded = phrase.normalize('NFKC').toLocaleLowerCase();
      const namedPaths = new Set(scoped.filter(relative => {
        const basename = path.posix.basename(relative).toLocaleLowerCase();
        return folded.includes(basename);
      }));
      paths.push(...[...namedPaths, ...scoped.filter(relative => !namedPaths.has(relative))].slice(0,WORKSPACE_SEARCH_LIMITS.files));
    } else paths.push(...scoped.slice(0,WORKSPACE_SEARCH_LIMITS.files));
  }
  else {
    const folders=[{path:'',depth:0}];
    while (folders.length && scannedDirectories<WORKSPACE_SEARCH_LIMITS.directories && paths.length<WORKSPACE_SEARCH_LIMITS.files) {
      const folder=folders.shift();
      if (folder.depth>WORKSPACE_SEARCH_LIMITS.depth) continue;
      let listing;
      try { listing=await listAgentLinkWorkspace(rootPath,folder.path||'.'); }
      catch { continue; }
      scannedDirectories++;
      for (const entry of listing.entries) {
        const relative=folder.path?`${folder.path}/${entry.name}`:entry.name;
        if (entry.type==='directory') {
          if (folder.depth<WORKSPACE_SEARCH_LIMITS.depth && !BLOCKED_SEARCH_SEGMENTS.has(entry.name.toLowerCase())) folders.push({path:relative,depth:folder.depth+1});
        } else if (searchableWorkspacePath(relative)) paths.push(relative);
        if (paths.length>=WORKSPACE_SEARCH_LIMITS.files) break;
      }
      if (listing.truncated) truncated=true;
    }
    if (folders.length || paths.length>=WORKSPACE_SEARCH_LIMITS.files || scannedDirectories>=WORKSPACE_SEARCH_LIMITS.directories) truncated=true;
  }
  const foldedPhrase=phrase.normalize('NFKC').toLocaleLowerCase();
  const termsFrom = value => [...new Set(value.split(/[^\p{L}\p{N}_-]+/u)
    .filter(term => term.length >= 3 && !SEARCH_STOP_WORDS.has(term)))];
  const terms=termsFrom(foldedPhrase).slice(0,12);
  const preferredTerms = contextQuery ? termsFrom(contextQuery.normalize('NFKC').toLocaleLowerCase()).slice(0,64) : terms;
  const excerptTerms=terms.length?terms:[foldedPhrase];
  const matches=[];
  const rankMatches = (a,b) =>
    Number(preferredPaths.has(b.path.slice(1))) - Number(preferredPaths.has(a.path.slice(1))) || compareWorkspaceMatches(a,b);
  let scannedFiles=0,scannedBytes=0;
  for (const relative of paths) {
    if (scannedFiles>=WORKSPACE_SEARCH_LIMITS.files || scannedBytes>=WORKSPACE_SEARCH_LIMITS.bytes || (mode==='phrase' && matches.length>=limit)) { truncated=true; break; }
    scannedFiles++;
    try {
      const file=await readAgentLinkWorkspaceFile(rootPath,relative);
      const documentFile=Boolean(file.documentType);
      const searchableBytes=documentFile?Buffer.byteLength(file.text,'utf8'):file.size;
      if (searchableBytes>WORKSPACE_SEARCH_LIMITS.fileBytes || scannedBytes+searchableBytes>WORKSPACE_SEARCH_LIMITS.bytes) { truncated=true; continue; }
      scannedBytes+=searchableBytes;
      if (file.truncated) truncated=true;
      const records=documentFile?file.sections.map(section=>({text:section.text,line:section.displayLine,location:section.location})):
        file.text.split(/\r?\n/).map((text,index)=>({text,line:index+1}));
      const hits=[];
      const namedFileScore=mode==='terms' && foldedPhrase.includes(path.posix.basename(relative).toLocaleLowerCase()) ? 3 : 0;
      const lineTerms = preferredPaths.has(relative) ? preferredTerms : terms;
      const citedLines = preferredPaths.get(relative);
      for (let index=0;index<records.length;index++) {
        const record=records[index];
        const normalized=record.text.normalize('NFKC').toLocaleLowerCase();
        const score=mode==='terms'?scoreWorkspaceLine(normalized,foldedPhrase,lineTerms):Number(normalized.includes(foldedPhrase));
        if (!documentFile && citedLines?.has(record.line)) hits.push({ index, score: 1000 });
        else if (score) hits.push({ index, score: score + namedFileScore });
        if (mode==='phrase' && hits.length+matches.length>=limit) { truncated=true; break; }
      }
      // An explicit file request need not repeat words inside that file.
      if (!hits.length && citedLines?.size === 0) {
        const index = records.findIndex(record => record.text.trim());
        if (index >= 0) hits.push({ index, score: 1 });
      }
      if (mode==='terms') hits.sort((a,b)=>b.score-a.score||a.index-b.index);
      const covered = new Set();
      let retained = 0;
      const matchPath=`/${file.path}`;
      for (const { index, score } of hits) {
        if (covered.has(index)) continue;
        if (retained >= limit) { truncated=true; break; }
        retained++;
        const record=records[index];
        if (documentFile) {
          const clean=record.text.trim().replace(/\s+/gu,' ');
          const excerpt=clean.length>1200?`${clean.slice(0,1197)}…`:clean;
          const snippet=clean.length>220?`${clean.slice(0,217)}…`:clean;
          matches.push({path:matchPath,line:record.line,locator:record.location,citation:`${matchPath}:${record.location}`,excerptStart:record.line,excerptEnd:record.line,excerpt,snippet,score});
        } else {
          let excerptStart=Math.max(0,index-2),excerptEnd=Math.min(records.length,index+3);
          if (mode==='terms') {
            excerptStart=index;
            excerptEnd=index+1;
            while (excerptStart>Math.max(0,index-2) && !covered.has(excerptStart-1)) excerptStart--;
            while (excerptEnd<Math.min(records.length,index+3) && !covered.has(excerptEnd)) excerptEnd++;
            for (let line=excerptStart;line<excerptEnd;line++) covered.add(line);
          }
          const excerpt=records.slice(excerptStart,excerptEnd).map((sourceRecord,offset)=>{
            if (mode==='terms') return `${excerptStart+offset+1}: ${matchSourceLine(sourceRecord.text,lineTerms.length ? lineTerms : excerptTerms)}`;
            const clean=sourceRecord.text.trim().replace(/\s+/gu,' ');
            const bounded=clean.length>220?`${clean.slice(0,217)}…`:clean;
            return `${excerptStart+offset+1}: ${bounded}`;
          }).join('\n').slice(0,1200);
          const snippet=record.text.trim().replace(/\s+/gu,' ');
          matches.push({path:matchPath,line:record.line,excerptStart:excerptStart+1,excerptEnd,excerpt,
            citation:`${matchPath}:${excerptStart+1}-${excerptEnd}`,snippet:snippet.length>220?`${snippet.slice(0,217)}…`:snippet,score});
        }
      }
      if (mode==='terms' && matches.length>limit) {
        matches.sort(rankMatches);
        matches.length=limit;
        truncated=true;
      }
    } catch { /* Missing, unsafe, binary or unreadable files are skipped. */ }
  }
  if (matches.length>=limit) truncated=true;
  if (mode==='terms') matches.sort(rankMatches);
  return {matches:matches.slice(0,limit).map(({score,...match})=>match),scannedFiles,scannedBytes,scannedDirectories,truncated};
}

export async function buildAgentWorkspaceContext(rootPath, paths, query, { maxBytes = 16*1024, namedFilesOnly = false } = {}) {
  const scopes=normalizeAgentWorkspaceFiles(Array.isArray(paths)?paths:[]);
  if (!scopes.length || typeof query!=='string' || query.trim().length<2) return {text:'',citations:[],truncated:false};
  const phrase = query.trim();
  // Resolve references against the approved paths before shortening the search text.
  const references = new Map();
  for (const match of phrase.matchAll(/([`"'])([^\r\n]*?)\1|(?:^|[\s(,\[])([\p{L}\p{N}_./\\-]+(?::\d+(?:-\d+)?)?)/gu)) {
    const token = (match[2] ?? match[3]).replaceAll('\\', '/').replace(/^\.\//, '').replace(/\.$/, '').toLowerCase();
    const range = /:(\d+)(?:-(\d+))?$/.exec(token);
    const key = range ? token.slice(0,range.index) : token;
    if (!references.has(key)) references.set(key, new Set());
    if (range) {
      const first = Number(range[1]), last = Number(range[2] ?? range[1]);
      if (first > 0 && Number.isSafeInteger(last) && last >= first) {
        references.get(key).add(first + Math.min(2, Math.floor((last - first) / 2)));
      }
    }
  }
  const preferredPaths = new Map();
  for (const relative of scopes) {
    const key = relative.toLowerCase();
    const lines = references.get('/' + key) ?? references.get(key) ?? references.get(path.posix.basename(key));
    if (lines) preferredPaths.set(relative, lines);
  }
  if (namedFilesOnly && !preferredPaths.size) return {text:'',citations:[],truncated:false};
  const searchText = phrase.length > 240 ? `${phrase.slice(0,119)} ${phrase.slice(-120)}` : phrase;
  const result=await searchWorkspace(rootPath, { query:searchText, allowedPaths:namedFilesOnly ? [...preferredPaths.keys()] : scopes,
    mode:'terms', resultLimit:WORKSPACE_SEARCH_LIMITS.results, preferredPaths, contextQuery:phrase.slice(0,8000) });
  const blocks=[],citations=[],seen=new Set();
  let bytes=0;
  for (const match of result.matches) {
    const citation=match.citation||`${match.path}:${match.excerptStart}-${match.excerptEnd}`;
    if (seen.has(citation)) continue;
    const block=`Source: ${citation}\n${match.excerpt}`;
    const blockBytes=Buffer.byteLength(block,'utf8')+(blocks.length?2:0);
    if (bytes+blockBytes>maxBytes) { result.truncated=true; continue; }
    seen.add(citation); citations.push(citation); blocks.push(block); bytes+=blockBytes;
  }
  return {text:blocks.join('\n\n'),citations,truncated:result.truncated};
}

export async function listApprovedProjectFiles(rootPath, paths) {
  const root = await realRoot(rootPath);
  const listed = await Promise.all(normalizeAgentWorkspaceFiles(paths).slice(0, 25).map(async relative => {
    try {
      const file = await walkExisting(root, parseRelative(relative));
      return (await fs.lstat(file.path)).isFile() ? relative : null;
    } catch { return null; }
  }));
  return listed.filter(Boolean);
}

export async function writeAgentLinkWorkspaceFile(rootPath, { path: relativePath, text, expectedSha256 = '', createOnly = false } = {}, options = {}) {
  if (typeof createOnly !== 'boolean') throw failure('createOnly must be a boolean.');
  if (typeof expectedSha256 !== 'string') throw failure('expectedSha256 must be a string.');
  const binary = Buffer.isBuffer(options.binaryContent);
  if (binary ? !createOnly : (typeof text !== 'string' || text.includes('\0'))) {
    throw failure(binary ? 'Attachments must use create-only storage.' : 'Provide UTF-8 text content.');
  }
  const content = binary ? options.binaryContent : Buffer.from(text, 'utf8');
  const maxBytes = binary ? MAX_LINK_ATTACHMENT_BYTES : MAX_LINK_WORKSPACE_FILE_BYTES;
  if (content.length > maxBytes) throw failure(`Files are limited to ${maxBytes} bytes.`, 413, 'workspace_file_too_large');
  const segments = parseRelative(relativePath, options);
  if (!binary && DOCUMENT_EXTENSIONS.has(workspaceExtension(segments.at(-1)))) throw failure('PDF, Word, PowerPoint, and Excel documents are read-only in the text workspace editor.', 415, 'workspace_document_read_only');
  const root = await realRoot(rootPath);
  const parent = await walkExisting(root, segments.slice(0, -1), {createDirectories:options.createDirectories === true});
  const parentInfo = await fs.lstat(parent.path);
  if (!parentInfo.isDirectory()) throw failure('The file parent path is not a directory.', 400, 'workspace_path_not_directory');
  const targetName = segments.at(-1);
  const target = path.join(parent.path, targetName);
  return withWriteLock(target, async () => {
  let prior = null;
  try {
    prior = await fs.lstat(target);
    if (prior.isSymbolicLink() || !prior.isFile()) throw failure('Only regular text files can be replaced.', 403, 'workspace_target_denied');
    const realTarget = await fs.realpath(target);
    assertInside(root, realTarget);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const creating = createOnly || (!prior && !expectedSha256);
  if (creating) {
    if (prior && binary && prior.size === content.length &&
        (await readAgentLinkWorkspaceFile(rootPath, relativePath, { asAttachment: true })).equals(content)) {
      options.assertCurrent?.();
      return { path: segments.join('/'), size: content.length, sha256: hash(content), created: false };
    }
    if (prior) throw failure('The file already exists; use its current SHA-256 to replace it.', 409, 'workspace_file_exists');
  } else {
    if (!prior || !/^[a-f0-9]{64}$/.test(String(expectedSha256))) throw failure('Replacing a file requires its current SHA-256 digest.', 409, 'workspace_expected_hash_required');
    if (prior.size > MAX_LINK_WORKSPACE_FILE_BYTES) throw failure(`Text files are limited to ${MAX_LINK_WORKSPACE_FILE_BYTES} bytes.`, 413, 'workspace_file_too_large');
    const existing = await fs.readFile(target);
    decodeText(existing);
    if (hash(existing) !== expectedSha256) throw failure('The file changed since it was read; read it again before replacing it.', 409, 'workspace_file_changed');
  }
  const outputHash = hash(content);
  const temp = path.join(parent.path, `.hexigrid-write-${crypto.randomUUID()}.tmp`);
  const mode = prior ? prior.mode & 0o777 : 0o600;
  try {
    const handle = await fs.open(temp, 'wx', mode);
    try { await handle.writeFile(content); await handle.sync(); }
    finally { await handle.close(); }
    const verifiedParent = await fs.realpath(parent.path);
    assertInside(root, verifiedParent);
    if (creating) {
      options.assertCurrent?.();
      try { await fs.link(temp, target); }
      catch (error) { if (error.code === 'EEXIST') throw failure('The file already exists; use its current SHA-256 to replace it.', 409, 'workspace_file_exists'); throw error; }
    } else {
      const latest = await fs.readFile(target);
      if (hash(latest) !== expectedSha256) throw failure('The file changed while the update was being prepared; read it again before replacing it.', 409, 'workspace_file_changed');
      options.assertCurrent?.();
      await fs.rename(temp, target);
    }
    return { path: segments.join('/'), size: content.length, sha256: outputHash, created: !prior };
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  });
}
