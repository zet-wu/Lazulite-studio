import {addImportWarning, type ImportWarning} from '../import-warnings';
const externalWarnings=new WeakMap<Document,ImportWarning[]>();
function warn(node:Element,key:string){const warnings=externalWarnings.get(node.ownerDocument);if(!warnings)return false;addImportWarning(warnings,key);return true;}
import { message, MessageError } from '../../domain/messages';
import { validateAgents } from '../../domain/amll-compatibility';
import { timeEnvelope } from '../../domain/lyric-commands';
import type { ProjectEditing } from '../../domain/project-editing';
import { isUntimedSeparator, isUntimedXmlWhitespace } from '../export-separators';
import { validateTranslationTracks } from '../../domain/translation-editing';
import { isBackgroundLine, isMainLine, plainTranslation, type TranslationTrack, createWord, LYRIC_SCHEMA_VERSION, type LyricAgent, type LyricDocument, type LyricLine, type LyricWord, type RomanizationContent, type RomanizationTrack, type RomanizationUnit, type RubyUnit, type TimeMs } from '../../domain/lyric-document';

const TTML = 'http://www.w3.org/ns/ttml';
const TTS = 'http://www.w3.org/ns/ttml#styling';
const TTM = 'http://www.w3.org/ns/ttml#metadata';
const XML = 'http://www.w3.org/XML/1998/namespace';
const STUDIO = 'urn:lazulite:studio:draft';
const ITUNES = 'http://music.apple.com/lyric-ttml-internal';
const ITUNES_EXT = 'http://itunes.apple.com/lyric-ttml-extensions';
const AMLL = 'http://www.example.com/ns/amll';

const attr = (node: Element, ns: string | null, name: string) => node.getAttributeNS(ns, name) ?? (ns === ITUNES ? node.getAttributeNS(ITUNES_EXT, name) : null);
const is = (node: Element, ns: string, name: string) => (node.namespaceURI === ns || ns === TTML && node.namespaceURI === null || ns === ITUNES && (node.namespaceURI === TTML || node.namespaceURI === null)) && node.localName === name;

function readAgent(node: Element): LyricAgent {
  const id = attr(node, XML, 'id');
  if (!id) throw new MessageError(message('ttml.agentId'));
  const strict = (element: Element, allowed: string[]) => {
    for (const a of Array.from(element.attributes)) {
      if (a.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      if (allowed.includes(a.namespaceURI ? `{${a.namespaceURI}}${a.localName}` : a.localName)) continue;
      if(warn(element,'import.ignoredAttribute'))continue;
      throw new MessageError(message('ttml.agentAttribute',{id,element:element.localName,attribute:a.name}));
    }
  };
  strict(node, ['type', `{${XML}}id`]);
  let name: string | null = null, actorRef: string | undefined;
  for (const child of Array.from(node.children)) {
    if (is(child, TTM, 'name') && name === null) { strict(child, []); name = textOnly(child, `歌手 ${id} 的 name`); }
    else if (is(child, TTM, 'actor') && actorRef === undefined) {
      strict(child, ['agent']);
      actorRef = attr(child, null, 'agent') ?? '';
      if (!/^[A-Za-z_][\w.-]*$/.test(actorRef) || child.children.length || child.textContent?.trim()) throw new MessageError(message('ttml.agentActor',{id}));
    } else throw new MessageError(message('ttml.agentStructure',{id,element:child.localName}));
  }
  return { id, name, type: attr(node, null, 'type'), ...(actorRef === undefined ? {} : { actorRef }) };
}

function parseTime(value: string): number {
  const raw = value.trim();
  const decimalMs = (text: string) => {
    const [whole, fraction = ''] = text.split('.');
    return Number(whole) * 1000 + Number((fraction + '000').slice(0, 3)) + Number(`0.${fraction.slice(3) || '0'}`);
  };
  let ms: number;
  if (/^\d+(?:\.\d+)?ms$/.test(raw)) ms = Number(raw.slice(0, -2));
  else if (/^\d+(?:\.\d+)?s?$/.test(raw)) ms = decimalMs(raw.replace(/s$/, ''));
  else {
    const match = /^(?:(\d+):)?(\d+):(\d{2}(?:\.\d+)?)$/.exec(raw);
    if (!match || Number(match[3]) >= 60 || match[1] !== undefined && Number(match[2]) >= 60) throw new MessageError(message('ttml.unsupportedTime',{value}));
    ms = Number(match[1] ?? 0) * 3600000 + Number(match[2]) * 60000 + decimalMs(match[3]);
  }
  if (!Number.isSafeInteger(Math.round(ms))) throw new MessageError(message('ttml.timeOverflow',{value}));
  return ms;
}

function timeText(ms: number) {
  if (!Number.isSafeInteger(ms) || ms < 0) throw new MessageError(message('ttml.timeInvalid'));
  const seconds = Math.floor(ms / 1000);
  const tail = `${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  return seconds >= 3600 ? `${String(Math.floor(seconds / 3600)).padStart(2, '0')}:${tail}` : tail;
}

function boundaries(node: Element, parentStart: number, parentEnd: TimeMs, absoluteTimes: boolean, draft = false): [TimeMs, TimeMs] {
  if (attr(node, null, 'timeContainer') === 'seq') throw new MessageError(message('ttml.sequential'));
  const beginRaw = attr(node, null, 'begin');
  const endRaw = attr(node, null, 'end');
  const durRaw = attr(node, null, 'dur');
  const nulls = (attr(node, STUDIO, 'null') ?? '').split(/\s+/);
  // AMLL uses absolute media times; ordinary TTML offsets remain relative.
  const value = (raw: string) => absoluteTimes || /^\d+(?:\.\d+)?$/.test(raw.trim()) || /^\d+:\d{2}(?::\d{2})?(?:\.\d+)?$/.test(raw.trim())
    ? parseTime(raw) : parentStart + parseTime(raw);
  const begin = nulls.includes('begin') ? null : beginRaw === null ? null : value(beginRaw);
  const endFromEnd = endRaw === null ? null : value(endRaw);
  const endFromDur = durRaw === null ? null : (begin ?? parentStart) + parseTime(durRaw);
  const end = nulls.includes('end') ? null : [endFromEnd, endFromDur].filter((value): value is number => value !== null).reduce<number | null>((left, value) => left === null ? value : Math.min(left, value), null);
  // Saved editor drafts may contain timing issues; reopen them without changing endpoints.
  if (!draft && parentEnd !== null && ((begin !== null && begin > parentEnd) || (end !== null && end > parentEnd)) && !warn(node,'import.childOutside')) throw new MessageError(message('ttml.childOutside'));
  return [begin, end];
}

function textOnly(node: Element, label: string): string {
  if (Array.from(node.childNodes).some((child) => child.nodeType !== Node.TEXT_NODE && child.nodeType !== Node.CDATA_SECTION_NODE)) throw new MessageError(message('ttml.textStructure',{label}));
  return node.textContent ?? '';
}

function checkAttributes(node: Element, allowed: string[], word = false) {
  for (const attribute of Array.from(node.attributes)) {
    if (attribute.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
    if (attribute.namespaceURI === null && allowed.includes(attribute.localName)) continue;
    if (attribute.namespaceURI === XML && ['id', 'lang', 'space'].includes(attribute.localName)) continue;
    if (word && attribute.namespaceURI === AMLL && attribute.localName === 'obscene') {
      if (!['true', 'false'].includes(attribute.value)) throw new MessageError(message('ttml.obsceneBoolean'));
      continue;
    }
    if (attribute.namespaceURI === TTS && attribute.localName === 'ruby') continue;
    if (attribute.namespaceURI === TTM && attribute.localName === 'agent') {
      if (['base','textContainer','text'].includes(attr(node,TTS,'ruby')??'')) throw new MessageError(message('ttml.rubySinger'));
      continue;
    }
    if (attribute.namespaceURI === TTM && attribute.localName === 'role') {
      if (!word && attribute.value.split(/\s+/).includes('expletive')) throw new MessageError(message('ttml.expletiveWord'));
      continue;
    }
    if ([ITUNES, ITUNES_EXT].includes(attribute.namespaceURI ?? '') && ['key', 'timing', 'songPart'].includes(attribute.localName)) continue;
    if (attribute.namespaceURI === STUDIO && ['id', 'kind', 'null'].includes(attribute.localName)) continue;
    if(warn(node,'import.ignoredAttribute'))continue;
    throw new MessageError(message('ttml.attribute',{attribute:attribute.name,element:node.localName}));
  }
}

function makeWord(node: Node, lineId: string, index: number, lineStart: number, lineEnd: TimeMs, absoluteTimes: boolean, draft: boolean): LyricWord | null {
  const id = `${lineId}:word:${index}`;
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
    const text = node.nodeValue ?? '';
    if (!text.trim() && /[\r\n]/.test(text) && (node.parentElement?.closest('[xml\\:space]')?.getAttributeNS(XML, 'space') !== 'preserve')) return null;
    return text ? createWord(text, id) : null;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) throw new MessageError(message('ttml.lineChild'));
  const element = node as Element;
  if (!is(element, TTML, 'span')) throw new MessageError(message('ttml.elementUnsupported',{context:'TTML line child',element:element.localName}));
  checkAttributes(element, ['begin', 'end', 'dur'], true);
  const roles = (attr(element, TTM, 'role') ?? '').split(/\s+/).filter(Boolean);
  if (roles.some(role => role !== 'expletive')) throw new MessageError(message('ttml.roleUnsupported',{context:'word',role:roles.join(' ')}));
  if (roles.includes('expletive') && attr(element, AMLL, 'obscene') === 'false') throw new MessageError(message('ttml.expletiveConflict'));
  const obscene = roles.includes('expletive') || attr(element, AMLL, 'obscene') === 'true';
  const agentRefs = (attr(element, TTM, 'agent') ?? '').split(/\s+/).filter(Boolean);
  const identity = agentRefs.length ? { agentRefs } : {};
  const wordId = attr(element, STUDIO, 'id') ?? id;
  const [beginMs, endMs] = boundaries(element, lineStart, lineEnd, absoluteTimes, draft);
  const rubyKind = attr(element, TTS, 'ruby');
  if (!rubyKind) {
    const text = textOnly(element, 'Word');
    return text ? { ...createWord(text, wordId), beginMs, endMs, obscene, ...identity } : null;
  }
  if (rubyKind !== 'container') throw new MessageError(message('ttml.rubyKind',{kind:rubyKind??''}));
  const parts = Array.from(element.children);
  if (parts.length !== 2 || parts.some((part) => !is(part, TTML, 'span'))) throw new MessageError(message('ttml.rubyPair'));
  const base = parts.find((part) => attr(part, TTS, 'ruby') === 'base');
  const reading = parts.find((part) => ['text', 'textContainer'].includes(attr(part, TTS, 'ruby') ?? ''));
  if (!base || !reading) throw new MessageError(message('ttml.rubyMissing'));
  checkAttributes(base, []);
  checkAttributes(reading, []);
  const text = textOnly(base, '注音 base');
  if (!text) throw new MessageError(message('ttml.rubyBaseEmpty'));
  const rubyUnits: RubyUnit[] = [];
  let unitIndex = 0;
  for (const child of Array.from(reading.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
      const value = child.nodeValue ?? '';
      if (!value.trim() && /[\r\n]/.test(value)) continue;
      if (value) rubyUnits.push({ id: `${wordId}:ruby:${unitIndex++}`, reading: value, beginMs: null, endMs: null });
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE || !is(child as Element, TTML, 'span')) throw new MessageError(message('ttml.rubyReadingNode'));
    const part = child as Element;
    checkAttributes(part, ['begin', 'end', 'dur']);
    if (attr(reading, TTS, 'ruby') === 'textContainer' && attr(part, TTS, 'ruby') !== 'text') throw new MessageError(message('ttml.rubyUnits'));
    const value = textOnly(part, '注音 reading unit');
    if (!value) throw new MessageError(message('ttml.rubyUnitEmpty'));
    const [unitBegin, unitEnd] = boundaries(part, lineStart, lineEnd, absoluteTimes, draft);
    rubyUnits.push({ id: attr(part, STUDIO, 'id') ?? `${wordId}:ruby:${unitIndex}`, reading: value, beginMs: unitBegin, endMs: unitEnd });
    unitIndex++;
  }
  if (!rubyUnits.length) throw new MessageError(message('command.rubyEmpty'));
  const explicitNulls = (attr(element, STUDIO, 'null') ?? '').split(/\s+/);
  const rubyEnvelope = timeEnvelope(rubyUnits);
  return {
    ...createWord(text, wordId), obscene, ...identity,
    beginMs: explicitNulls.includes('begin') ? null : beginMs ?? (rubyUnits.every((unit) => unit.beginMs !== null) ? rubyEnvelope.beginMs : null),
    endMs: explicitNulls.includes('end') ? null : endMs ?? (rubyUnits.every((unit) => unit.endMs !== null) ? rubyEnvelope.endMs : null),
    rubyUnits,
  };
}

function readRomanization(item: Element, lineId: string, absoluteTimes: boolean, namespace: string, background = false): RomanizationContent {
  if (background) {
    // Remove the wrapper before reading bare separators, so edge whitespace keeps unknown endpoints.
    item = item.cloneNode(true) as Element;
    const walker = item.ownerDocument.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    const first = texts[0], last = texts.at(-1);
    if (first?.data.startsWith('(') && last?.data.endsWith(')')) { first.data = first.data.slice(1); last.data = last.data.slice(0, -1); }
  }
  const id = attr(item, STUDIO, 'id') ?? crypto.randomUUID();
  if (!item.children.length && attr(item, STUDIO, 'kind') !== 'timed') return { id, lineId, kind: 'plain', text: textOnly(item, 'Transliteration') };
  const units: RomanizationUnit[] = [];
  let pending = '';
  for (const node of Array.from(item.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
      const value = node.nodeValue ?? '';
      if (value.trim() || !/[\r\n]/.test(value) || item.getAttributeNS(XML, 'space') === 'preserve') {
        if (isUntimedSeparator({ id: '', text: value, beginMs: null, endMs: null })) units.push({ id: crypto.randomUUID(), text: value, beginMs: null, endMs: null });
        else if (units.length) units[units.length - 1].text += value; else pending += value;
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || !is(node as Element, namespace, 'span')) throw new MessageError(message('ttml.transliterationChild'));
    const span = node as Element;
    checkAttributes(span, ['begin', 'end', 'dur']);
    if (attr(span, TTM, 'role')) throw new MessageError(message('ttml.transliterationRole'));
    const [beginMs, endMs] = boundaries(span, 0, null, absoluteTimes);
    units.push({ id: attr(span, STUDIO, 'id') ?? crypto.randomUUID(), text: pending + textOnly(span, 'Word transliteration'), beginMs, endMs });
    pending = '';
  }
  return { id, lineId, kind: 'timed', units };
}

export function parseLyricTtml(xml: string, { draft = false, warnings }: { draft?: boolean; warnings?:ImportWarning[] } = {}): LyricDocument {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new MessageError(message('ttml.entities'));
  const parsed = new DOMParser().parseFromString(xml, 'application/xml');
  if (parsed.querySelector('parsererror')) throw new MessageError(message('ttml.xml'));
  const root = parsed.documentElement;
  if (root.namespaceURI !== TTML || root.localName !== 'tt') throw new MessageError(message('ttml.root'));
  if(warnings&&!draft) {
    externalWarnings.set(parsed,warnings);
    for(const node of Array.from(root.getElementsByTagName('*'))) {
      const role=attr(node,TTM,'role');
      if(role) {
        const known=role.split(/\s+/).filter(value=>['expletive','x-bg','x-translation','x-roman'].includes(value));
        if(known.join(' ')!==role){addImportWarning(warnings,'import.ignoredRole');if(known.length)node.setAttributeNS(TTM,'ttm:role',known.join(' '));else node.removeAttributeNS(TTM,'role');}
      }
    }
  }
  checkAttributes(root, ['begin', 'end']);
  const absoluteTimes = attr(root, ITUNES, 'timing') !== null;
  const usedLineIds=new Set<string>();
  const uniqueLineId=(id:string)=>{
    let next=id;
    if(warnings&&!draft&&usedLineIds.has(id)){next=`${id}-${crypto.randomUUID()}`;addImportWarning(warnings,'import.duplicateId');}
    usedLineIds.add(next);return next;
  };
  const agents: LyricAgent[] = [];
  const metadata: Record<string, string[]> = Object.create(null);
  const lines: LyricLine[] = [];
  const translationTracks: TranslationTrack[] = [];
  const romanizationTracks: RomanizationTrack[] = [];
  const backgroundContents: Array<{ parentId: string; backgroundId: string | null; content: RomanizationContent }> = [];
  const standaloneBgByParentId = new Map<string, Array<{ line: LyricLine; rawBgId: string | null }>>();
  const inlineRomanizationTracks = new Map<string, RomanizationTrack>();
  const addMetadata = (key: string, value: string) => { (metadata[key] ??= []).push(value); };
  const readAppleMetadata = (node: Element) => {
    checkAttributes(node, []);
    for (const group of Array.from(node.children)) {
      if (!is(group, ITUNES, 'songwriters') && !is(group, ITUNES, 'translations') && !is(group, ITUNES, 'transliterations')) {if(warn(group,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'iTunes metadata',element:group.localName}));}
      checkAttributes(group, []);
      for (const entry of Array.from(group.children)) {
        if (is(group, ITUNES, 'songwriters')) {
          if (!is(entry, ITUNES, 'songwriter')) {if(warn(entry,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'songwriter',element:entry.localName}));}
          checkAttributes(entry, []);
          addMetadata('songwriter', textOnly(entry, 'Songwriter'));
          continue;
        }
        const translation = is(group, ITUNES, 'translations');
        if (!is(entry, ITUNES, translation ? 'translation' : 'transliteration')) {if(warn(entry,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'iTunes sublyric',element:entry.localName}));}
        checkAttributes(entry, translation ? ['type'] : []);
        const purpose = attr(entry, null, 'type') ?? 'subtitle';
        if (translation && purpose !== 'subtitle' && purpose !== 'replacement') throw new MessageError(message('ttml.translationType'));
        const track = { ...(translation ? { purpose: purpose as TranslationTrack['purpose'] } : {}),
          id: attr(entry, STUDIO, 'id') ?? crypto.randomUUID(),
          language: attr(entry, XML, 'lang'), contents: [] as RomanizationContent[],
        };
        for (const item of Array.from(entry.children)) {
          if (!is(item, ITUNES, 'text')) {if(warn(item,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'iTunes sublyric child',element:item.localName}));}
          checkAttributes(item, ['for']);
          const lineId = attr(item, null, 'for');
          if (!lineId&&warn(item,'import.orphan'))continue;
          if (!lineId) throw new MessageError(message('ttml.sublyricReference'));
          const background = Array.from(item.children).filter(node => attr(node, TTM, 'role') === 'x-bg');

          const main = item.cloneNode(true) as Element;
          for (const node of Array.from(main.children)) if (attr(node, TTM, 'role') === 'x-bg') node.remove();
          const parts = [...((!background.length || main.children.length || Array.from(main.childNodes).some(node => node.nodeValue && (node.nodeValue.trim() || root.getAttributeNS(XML, 'space') === 'preserve' || !/[\r\n]/.test(node.nodeValue))) || attr(main, STUDIO, 'id') || attr(main, STUDIO, 'kind')) ? [{ node: main, background: false }] : []),
            ...background.map(node => ({ node, background: true }))];
          for (const part of parts) {
            if (part.background && !is(part.node, ITUNES, 'span')) throw new MessageError(message('ttml.backgroundNode'));
            checkAttributes(part.node, ['for']);
            const content = readRomanization(part.node, lineId, absoluteTimes, part.node.namespaceURI ?? ITUNES, part.background);
            if (part.background) { backgroundContents.push({ parentId: lineId, backgroundId: attr(part.node, null, 'for'), content }); }
            track.contents.push(content);
          }
        }
        if (translation) translationTracks.push(track as TranslationTrack); else romanizationTracks.push(track);
      }
    }
  };
  const rootStart = attr(root, null, 'begin') === null ? 0 : parseTime(attr(root, null, 'begin')!);
  const head = Array.from(root.children).find((child) => is(child, TTML, 'head'));
  if (head) {
    checkAttributes(head, []);
    for (const child of Array.from(head.children)) {
      if (is(child, TTM, 'agent')) {
        agents.push(readAgent(child));
      } else if (is(child, TTML, 'metadata')) {
        for (const entry of Array.from(child.children)) {
          if (is(entry, TTM, 'agent')) {
            agents.push(readAgent(entry));
            continue;
          }
          if (is(entry, AMLL, 'meta')) {
            checkAttributes(entry, ['key', 'value']);
            const key = attr(entry, null, 'key');
            const value = attr(entry, null, 'value');
            if (!key || value === null) throw new MessageError(message('ttml.metadataFields'));
            addMetadata(key === 'musicName' ? 'title' : key === 'artists' ? 'artist' : key, value);
            continue;
          }
          if (is(entry, ITUNES, 'iTunesMetadata')) { readAppleMetadata(entry); continue; }
          if (entry.namespaceURI !== TTM) {if(warn(entry,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'metadata',element:entry.localName}));}
          checkAttributes(entry, []);
          if(entry.children.length&&warn(entry,'import.ignoredElement'))continue;
          addMetadata(entry.localName, textOnly(entry, 'Metadata'));
        }
      } else if(!warn(child,'import.ignoredElement')) throw new MessageError(message('ttml.elementUnsupported',{context:'TTML head child',element:child.localName}));
    }
  }
  const body = Array.from(root.children).find((child) => is(child, TTML, 'body'));
  if (!body || Array.from(root.children).some((child) => child !== head && child !== body && !warn(child,'import.ignoredElement'))) throw new MessageError(message('ttml.body'));
  const visit = (parent: Element, parentStart: number, parentEnd: TimeMs, depth: number, songPart: string | null) => {
    if (depth > 128) throw new MessageError(message('ttml.depth'));
    checkAttributes(parent, ['begin', 'end', 'dur', 'timeContainer']);
    const [ownBegin, ownEnd] = boundaries(parent, parentStart, parentEnd, absoluteTimes, draft);
    const start = ownBegin ?? parentStart;
    const part = attr(parent, ITUNES, 'songPart') ?? songPart;
    for (const child of Array.from(parent.children)) {
      if (is(child, TTML, 'div')) {
        visit(child, start, ownEnd, depth + 1, part);
        continue;
      }
      if (!is(child, TTML, 'p')) {if(warn(child,'import.ignoredElement'))continue;throw new MessageError(message('ttml.elementUnsupported',{context:'TTML body child',element:child.localName}));}
      checkAttributes(child, ['begin', 'end', 'dur']);
      const [beginMs, endMs] = boundaries(child, start, ownEnd, absoluteTimes, draft);
      const id = uniqueLineId(attr(child, XML, 'id') ?? attr(child, ITUNES, 'key') ?? `line-${lines.length + 1}`);
      const wordStart = beginMs ?? start;
      const inlineRomanizations: Array<{ language: string | null; content: RomanizationContent }> = [];
      const backgrounds: Element[] = [];
      const words: LyricWord[] = [];
      const lineUpper = beginMs !== null && endMs !== null ? Math.max(beginMs, endMs) : endMs;
      for (const [index, node] of Array.from(child.childNodes).entries()) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const role = attr(node as Element, TTM, 'role');
          if (role === 'x-translation' || role === 'x-roman') {
            checkAttributes(node as Element, []);
            const language = attr(node as Element, XML, 'lang');
            if (role === 'x-translation') translationTracks.push({ id: crypto.randomUUID(), language, purpose: 'subtitle', contents: [{ ...plainTranslation(textOnly(node as Element, role), id), id: attr(node as Element, STUDIO, 'id') ?? crypto.randomUUID() }] });
            else inlineRomanizations.push({ language, content: readRomanization(node as Element, id, absoluteTimes, TTML) });
            continue;
          }
          if (role === 'x-bg') {
            backgrounds.push(node as Element);
            continue;
          }
          if (role && role.split(/\s+/).filter(Boolean).some(value => value !== 'expletive')) throw new MessageError(message('ttml.roleUnsupported',{context:'TTML',role:role}));
        }
        const word = makeWord(node, id, index, wordStart, lineUpper, absoluteTimes, draft);
        if (word) words.push(word);
      }
      const agentRefs = (attr(child, TTM, 'agent') ?? '').split(/\s+/).filter(Boolean);
      if(warnings&&!draft)for(const ref of agentRefs)if(!agents.some(agent=>agent.id===ref)){agents.push({id:ref,name:null,type:'person'});addImportWarning(warnings,'import.unknownAgent');}
      if (agentRefs.some((ref) => !agents.some((agent) => agent.id === ref))) throw new MessageError(message('ttml.unknownAgent',{id}));
      const addInline = (values: typeof inlineRomanizations, lineId: string) => values.forEach((value, index) => {
        const key = `${value.language ?? ''}\u0000${index}`;
        let track = inlineRomanizationTracks.get(key);
        if (!track) {
          track = { id: crypto.randomUUID(), language: value.language, contents: [] };
          inlineRomanizationTracks.set(key, track);
        }
        track.contents.push({ ...value.content, lineId });
      });
      const standalone = words.length === 0 && backgrounds.length > 0;
      if (!standalone) {
        lines.push({ id, words, beginMs, endMs, agentRefs, backgroundOf: null, songPart: part });
        addInline(inlineRomanizations, id);
      }
      const pTranslations = standalone ? translationTracks.flatMap(track => track.contents.filter(item => item.lineId === id)) : [];
      const standaloneCreated: LyricLine[] = [];
      for (const [bgIndex, background] of backgrounds.entries()) {
        checkAttributes(background, ['begin', 'end', 'dur']);
        const [bgBegin, bgEnd] = boundaries(background, wordStart, ownEnd, absoluteTimes, draft);
        const rawBgId = attr(background, STUDIO, 'id') ?? attr(background, XML, 'id');
        const bgId = standalone && backgrounds.length === 1
          ? id
          : uniqueLineId(rawBgId ?? `${id}-bg${bgIndex || ''}`);
        const bgStart = bgBegin ?? wordStart;
        const bgUpper = bgBegin !== null && bgEnd !== null ? Math.max(bgBegin, bgEnd) : bgEnd;
        const bgRomanizations: typeof inlineRomanizations = [];
        const bgWords: LyricWord[] = [];
        for (const [index, node] of Array.from(background.childNodes).entries()) {
          const role = node.nodeType === Node.ELEMENT_NODE ? attr(node as Element, TTM, 'role') : null;
          if (role === 'x-translation' || role === 'x-roman') {
            checkAttributes(node as Element, []);
            const language = attr(node as Element, XML, 'lang');
            if (role === 'x-translation') translationTracks.push({ id: crypto.randomUUID(), language, purpose: 'subtitle', contents: [{ ...plainTranslation(textOnly(node as Element, role), bgId), id: attr(node as Element, STUDIO, 'id') ?? crypto.randomUUID() }] });
            else {
              const content = readRomanization(node as Element, bgId, absoluteTimes, TTML, true);
              bgRomanizations.push({ language, content });
            }
          } else {
            if (role && role.split(/\s+/).filter(Boolean).some(value => value !== 'expletive')) throw new MessageError(message('ttml.roleUnsupported',{context:'background',role:role}));
            const word = makeWord(node, bgId, index, bgStart, bgUpper, absoluteTimes, draft);
            if (word) bgWords.push(word);
          }
        }
        addInline(bgRomanizations, bgId);
        const rawBgAgents = (attr(background, TTM, 'agent') ?? '').split(/\s+/).filter(Boolean);
        if(warnings&&!draft)for(const ref of rawBgAgents)if(!agents.some(agent=>agent.id===ref)){agents.push({id:ref,name:null,type:'person'});addImportWarning(warnings,'import.unknownAgent');}
        if (rawBgAgents.some(ref => !agents.some(agent => agent.id === ref))) throw new MessageError(message('ttml.unknownAgent',{id:bgId}));
        const bgAgents = rawBgAgents.length || !standalone ? rawBgAgents : [...agentRefs];
        if (bgWords[0]?.text.startsWith('(') && bgWords.at(-1)!.text.endsWith(')')) {
          bgWords[0] = { ...bgWords[0], text: bgWords[0].text.replace(/^\(/, '') };
          const last = bgWords.length - 1;
          bgWords[last] = { ...bgWords[last], text: bgWords[last].text.replace(/\)$/, '') };
        }
        const explicitNulls = (attr(background, STUDIO, 'null') ?? '').split(/\s+/);
        const bgEnvelope = bgWords.length ? timeEnvelope(bgWords) : { beginMs: null, endMs: null };
        const fallbackBegin = standalone ? beginMs : null;
        const fallbackEnd = standalone ? endMs : null;
        const bgLine: LyricLine = {
          id: bgId,
          words: bgWords,
          beginMs: explicitNulls.includes('begin') ? null : bgBegin ?? fallbackBegin ?? (bgWords.every((word) => word.beginMs !== null) && bgWords.length ? bgEnvelope.beginMs : null),
          endMs: explicitNulls.includes('end') ? null : bgEnd ?? fallbackEnd ?? (bgWords.every((word) => word.endMs !== null) && bgWords.length ? bgEnvelope.endMs : null),
          agentRefs: bgAgents,
          backgroundOf: standalone ? null : id,
          ...(standalone ? { isBackground: true } : {}),
          songPart: standalone ? part : null,
        };
        lines.push(bgLine);
        if (standalone) {
          standaloneCreated.push(bgLine);
          const group = standaloneBgByParentId.get(id) ?? [];
          group.push({ line: bgLine, rawBgId });
          standaloneBgByParentId.set(id, group);
        }
      }
      if (standalone && standaloneCreated.length) {
        const firstId = standaloneCreated[0].id;
        if (firstId !== id) {
          addInline(inlineRomanizations, firstId);
          for (const content of pTranslations) content.lineId = firstId;
        } else {
          addInline(inlineRomanizations, id);
        }
      }
    }
  };
  visit(body, rootStart, null, 1, null);
  if (new Set(lines.map((line) => line.id)).size !== lines.length) throw new MessageError(message('ttml.duplicateLine'));
  for (const { parentId, backgroundId, content } of backgroundContents) {
    const attached = lines.filter(line => line.backgroundOf === parentId);
    let background: LyricLine | undefined;
    if (attached.length) {
      if (!backgroundId && attached.length > 1) throw new MessageError(message('ttml.backgroundFor'));
      background = attached.find(line => !backgroundId || line.id === backgroundId);
    } else {
      const standaloneGroup = standaloneBgByParentId.get(parentId) ?? [];
      if (standaloneGroup.length) {
        if (!backgroundId && standaloneGroup.length > 1) throw new MessageError(message('ttml.backgroundFor'));
        background = standaloneGroup.find(entry => !backgroundId || entry.line.id === backgroundId || entry.rawBgId === backgroundId)?.line
          ?? (standaloneGroup.length === 1 ? standaloneGroup[0].line : undefined);
      }
    }
    if (!background && warnings&&!draft){for(const track of [...translationTracks,...romanizationTracks])track.contents=track.contents.filter(item=>item!==content);addImportWarning(warnings,'import.orphan');continue;}
    if (!background) throw new MessageError(message('ttml.backgroundParent',{id:parentId}));
    content.lineId = background.id;
  }
  romanizationTracks.push(...inlineRomanizationTracks.values());
  if(warnings&&!draft)for(const track of [...romanizationTracks,...translationTracks])track.contents=track.contents.filter(content=>{if(lines.some(line=>line.id===content.lineId))return true;addImportWarning(warnings,'import.orphan');return false;});
  for (const track of [...romanizationTracks, ...translationTracks]) for (const content of track.contents) {
    if (!lines.some((line) => line.id === content.lineId)) throw new MessageError(message('ttml.unknownLine',{id:content.lineId}));
  }
  // Resolve all relative endpoints before quantizing; never round each ancestor.
  const quantize = (item: { beginMs: TimeMs; endMs: TimeMs }) => {
    if (item.beginMs !== null) item.beginMs = Math.floor(item.beginMs + 0.5 + Number.EPSILON * Math.max(1, item.beginMs));
    if (item.endMs !== null) item.endMs = Math.floor(item.endMs + 0.5 + Number.EPSILON * Math.max(1, item.endMs));
  };
  for (const line of lines) {
    quantize(line);
    for (const word of line.words) { quantize(word); word.rubyUnits.forEach(quantize); }
  }
  for (const track of [...romanizationTracks, ...translationTracks]) for (const content of track.contents) if (content.kind === 'timed') content.units.forEach(quantize);
  for (const agent of agents) if (agent.actorRef && !agents.some(a => a.id === agent.actorRef)) throw new MessageError(message('ttml.actorMissing',{id:agent.id,reference:agent.actorRef}));
  validateTranslationTracks(translationTracks, new Set(lines.map(line => line.id)));
  const document = { schemaVersion: LYRIC_SCHEMA_VERSION, lines, romanizationTracks, translationTracks, agents, metadata, language: attr(root, XML, 'lang') };
  if(warnings&&!draft&&(!lines.length||lines.length>20000))throw new MessageError(message('parse.lineCount'));
  if(warnings&&!draft){for(const line of lines)for(const word of line.words)for(const ref of word.agentRefs??[])if(!agents.some(agent=>agent.id===ref)){agents.push({id:ref,name:null,type:'person'});addImportWarning(warnings,'import.unknownAgent');}}
  validateAgents(document);
  return document;
}

function setTime(node: Element, begin: TimeMs, end: TimeMs, draft: boolean) {
  if (begin !== null) node.setAttribute('begin', timeText(begin));
  if (end !== null) node.setAttribute('end', timeText(end));
  if (draft) {
    const nulls = [begin === null ? 'begin' : '', end === null ? 'end' : ''].filter(Boolean);
    if (nulls.length) node.setAttributeNS(STUDIO, 'studio:null', nulls.join(' '));
  }
}

export function serializeLyricTtml(document: LyricDocument, options: { draft?: boolean; editing?: ProjectEditing } = {}): string {
  if (document.schemaVersion !== LYRIC_SCHEMA_VERSION) throw new MessageError(message('ttml.schema'));
  validateTranslationTracks(document.translationTracks, new Set(document.lines.map(line => line.id)));
  const draft = options.draft === true;
  const usedXmlIds = new Set<string>([
    ...document.agents.map(agent => agent.id),
    ...document.lines.map(line => line.id),
  ]);
  const standaloneBgIds = new Map<string, string>();
  for (const line of document.lines) {
    if (line.backgroundOf === null && isBackgroundLine(line)) {
      let candidate = `${line.id}-bg`;
      let suffix = 2;
      while (usedXmlIds.has(candidate)) candidate = `${line.id}-bg-${suffix++}`;
      usedXmlIds.add(candidate);
      standaloneBgIds.set(line.id, candidate);
    }
  }
  const xml = new DOMParser().parseFromString(`<tt xmlns="${TTML}" xmlns:tts="${TTS}" xmlns:ttm="${TTM}" xmlns:amll="${AMLL}"${draft ? ` xmlns:studio="${STUDIO}"` : ''}><body/></tt>`, 'application/xml');
  const root = xml.documentElement;
  root.setAttributeNS(XML, 'xml:space', 'preserve');
  if (document.language) root.setAttributeNS(XML, 'xml:lang', document.language);
  if (document.agents.length || Object.keys(document.metadata).length || document.romanizationTracks.length || document.translationTracks.length) {
    const head = xml.createElementNS(TTML, 'head');
    const metadataNode = xml.createElementNS(TTML, 'metadata');
    const songwriters = document.metadata.songwriter ?? [];
    for (const [key, values] of Object.entries(document.metadata)) for (const value of values) {
      if (!/^[A-Za-z][\w.-]*$/.test(key)) throw new MessageError(message('parse.metadataName',{key}));
      if (key === 'songwriter') continue;
      const entry = xml.createElementNS(AMLL, 'amll:meta');
      entry.setAttribute('key', key === 'title' ? 'musicName' : key === 'artist' ? 'artists' : key);
      entry.setAttribute('value', value);
      metadataNode.appendChild(entry);
    }
    const itunes = xml.createElementNS(ITUNES, 'iTunesMetadata');
    if (songwriters.length) {
      const group = xml.createElementNS(ITUNES, 'songwriters');
      for (const value of songwriters) {
        const writer = xml.createElementNS(ITUNES, 'songwriter');
        writer.textContent = value;
        group.appendChild(writer);
      }
      itunes.appendChild(group);
    }
    for (const agent of document.agents) {
      const entry = xml.createElementNS(TTM, 'ttm:agent');
      entry.setAttributeNS(XML, 'xml:id', agent.id);
      if (agent.type) entry.setAttribute('type', agent.type);
      if (agent.name !== null) {
        const name = xml.createElementNS(TTM, 'ttm:name');
        name.textContent = agent.name;
        entry.appendChild(name);
      }
      if (agent.actorRef) { const actor = xml.createElementNS(TTM, 'ttm:actor'); actor.setAttribute('agent', agent.actorRef); entry.appendChild(actor); }
      metadataNode.appendChild(entry);
    }
    if (document.romanizationTracks.length) {
      const group = xml.createElementNS(ITUNES, 'transliterations');
      for (const track of document.romanizationTracks) {
        const entry = xml.createElementNS(ITUNES, 'transliteration');
        if (draft) entry.setAttributeNS(STUDIO, 'studio:id', track.id);
        if (track.language !== null) entry.setAttributeNS(XML, 'xml:lang', track.language);
        let previousMain: { lineId: string; node: Element } | null = null;
        for (const content of track.contents) {
          const line = document.lines.find(line => line.id === content.lineId);
          if (!line) throw new MessageError(message('ttml.unknownLine',{id:content.lineId}));
          const isBg = isBackgroundLine(line);
          const isAttached = line.backgroundOf !== null;
          const parentId = line.backgroundOf ?? line.id;
          const parent: Element = isAttached && previousMain?.lineId === parentId ? previousMain.node : xml.createElementNS(ITUNES, 'text');
          parent.setAttribute('for', parentId);
          if (!parent.parentNode) entry.appendChild(parent);
          previousMain = isBg || !draft && content.kind === 'plain' && !content.text ? null : { lineId: line.id, node: parent };
          const textNode = isBg ? xml.createElementNS(ITUNES, 'span') : parent;
          if (isBg) { textNode.setAttributeNS(TTM, 'ttm:role', 'x-bg'); textNode.setAttribute('for', isAttached ? line.id : standaloneBgIds.get(line.id)!); }
          if (draft) {
            textNode.setAttributeNS(STUDIO, 'studio:id', content.id);
            textNode.setAttributeNS(STUDIO, 'studio:kind', content.kind);
          }
          if (content.kind === 'plain') textNode.appendChild(xml.createTextNode(isBg ? `(${content.text})` : content.text));
          else {
            if (!draft && !content.units.length) throw new MessageError(message('ttml.contentEmpty',{id:content.id}));
            if (isBg && content.units.length) textNode.appendChild(xml.createTextNode('('));
            const hasTimedText = content.units.some(item => !isUntimedSeparator(item));
            for (const unit of content.units) {
              if (!draft && isUntimedSeparator(unit) && hasTimedText) {
                textNode.appendChild(xml.createTextNode(unit.text)); continue;
              }
              if (!draft && !isUntimedSeparator(unit) && (unit.beginMs === null || unit.endMs === null)) throw new MessageError(message('ttml.unitNeedsTime',{id:unit.id}));
              const span = xml.createElementNS(ITUNES, 'span');
              if (draft) span.setAttributeNS(STUDIO, 'studio:id', unit.id);
              setTime(span, unit.beginMs, unit.endMs, draft);
              span.textContent = unit.text;
              textNode.appendChild(span);
            }
            if (isBg && content.units.length) textNode.appendChild(xml.createTextNode(')'));
          }
          if (isBg) parent.appendChild(textNode);
        }
        group.appendChild(entry);
      }
      itunes.appendChild(group);
    }
    if (document.translationTracks.length) {
      const group = xml.createElementNS(ITUNES, 'translations');
      for (const track of document.translationTracks) {
        const entry = xml.createElementNS(ITUNES, 'translation');
        if (draft) entry.setAttributeNS(STUDIO, 'studio:id', track.id);
        entry.setAttribute('type', track.purpose);
        if (track.language) entry.setAttributeNS(XML, 'xml:lang', track.language);
        group.appendChild(entry);
        for (const item of track.contents) {
        const line = document.lines.find(line => line.id === item.lineId);
        if (!line) throw new MessageError(message('ttml.unknownLine',{id:item.lineId}));
        const isBg = isBackgroundLine(line);
        const isAttached = line.backgroundOf !== null;
        const parent = xml.createElementNS(ITUNES, 'text');
        parent.setAttribute('for', line.backgroundOf ?? line.id);
        const content = isBg ? xml.createElementNS(ITUNES, 'span') : parent;
        if (isBg) { content.setAttributeNS(TTM, 'ttm:role', 'x-bg'); content.setAttribute('for', isAttached ? line.id : standaloneBgIds.get(line.id)!); }
        if (draft) { content.setAttributeNS(STUDIO, 'studio:id', item.id); content.setAttributeNS(STUDIO, 'studio:kind', item.kind); }
        if (item.kind === 'plain') content.textContent = isBg ? `(${item.text})` : item.text;
        else {
          if (!draft && !item.units.length) throw new MessageError(message('ttml.contentEmpty',{id:item.id}));
          if (isBg) content.appendChild(xml.createTextNode('('));
          const hasTimedText = item.units.some(unit => !isUntimedSeparator(unit));
          for (const unit of item.units) {
            if (!draft && isUntimedSeparator(unit) && hasTimedText) { content.appendChild(xml.createTextNode(unit.text)); continue; }
            if (!draft && !isUntimedSeparator(unit) && (unit.beginMs === null || unit.endMs === null)) throw new MessageError(message('ttml.unitNeedsTime',{id:unit.id}));
            const node = xml.createElementNS(ITUNES, 'span');
            if (draft) node.setAttributeNS(STUDIO, 'studio:id', unit.id);
            setTime(node, unit.beginMs, unit.endMs, draft); node.textContent = unit.text; content.appendChild(node);
          }
          if (isBg) content.appendChild(xml.createTextNode(')'));
        }
        if (isBg) parent.appendChild(content);
        entry.appendChild(parent);
        }
      }
      itunes.appendChild(group);
    }
    if (itunes.childNodes.length) metadataNode.appendChild(itunes);
    head.appendChild(metadataNode);
    root.insertBefore(head, root.firstChild);
  }
  const body = Array.from(root.children).find((child) => is(child, TTML, 'body'))!;
  const lineBounds = document.lines.flatMap((line) => [line.beginMs, line.endMs]).filter((value): value is number => value !== null);
  if (lineBounds.length) {
    body.setAttribute('dur', timeText(Math.max(...lineBounds)));
  }
  let div: Element | null = null;
  let currentPart: string | null | undefined;
  const backgrounds = new Map<string, LyricLine[]>();
  for (const line of document.lines) if (line.backgroundOf) {
    backgrounds.set(line.backgroundOf, [...(backgrounds.get(line.backgroundOf) ?? []), line]);
  }
  for (const parentId of backgrounds.keys()) if (!document.lines.some((line) => line.id === parentId && isMainLine(line))) throw new MessageError(message('ttml.backgroundNoParent',{id:parentId}));
  for (const line of document.lines) {
    if (line.backgroundOf) continue;
    if (!div || currentPart !== line.songPart) {
      currentPart = line.songPart;
      div = xml.createElementNS(TTML, 'div');
      if (currentPart) {
        div.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:itunes', ITUNES);
        div.setAttributeNS(ITUNES, 'itunes:songPart', currentPart);
      }
      body.appendChild(div);
    }
    const p = xml.createElementNS(TTML, 'p');
    p.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:itunes', ITUNES);
    p.setAttributeNS(XML, 'xml:id', line.id);
    p.setAttributeNS(ITUNES, 'itunes:key', line.id);
    setTime(p, line.beginMs, line.endMs, draft);
    if (line.agentRefs.length) p.setAttributeNS(TTM, 'ttm:agent', line.agentRefs.join(' '));
    const appendWord = (parent: Element, word: LyricWord, text: string) => {
      // XML with xml:space=preserve also faithfully carries tabs/newlines in body text.
      if (!draft && !word.agentRefs && isUntimedXmlWhitespace(word,options.editing)) {
        parent.appendChild(xml.createTextNode(text));
        return;
      }
      const span = xml.createElementNS(TTML, 'span');
      if (draft) span.setAttributeNS(STUDIO, 'studio:id', word.id);
      if (word.agentRefs?.length) span.setAttributeNS(TTM, 'ttm:agent', word.agentRefs.join(' '));
      if (word.obscene) {
        span.setAttributeNS(AMLL, 'amll:obscene', 'true');
        span.setAttributeNS(TTM, 'ttm:role', 'expletive');
      }
      setTime(span, word.beginMs, word.endMs, draft);
      if (!word.rubyUnits.length) span.textContent = text;
      else {
        span.setAttributeNS(TTS, 'tts:ruby', 'container');
        const base = xml.createElementNS(TTML, 'span');
        base.setAttributeNS(TTS, 'tts:ruby', 'base');
        base.textContent = text;
        span.appendChild(base);
        const reading = xml.createElementNS(TTML, 'span');
        reading.setAttributeNS(TTS, 'tts:ruby', 'textContainer');
        for (const unit of word.rubyUnits) {
          const part = xml.createElementNS(TTML, 'span');
          part.setAttributeNS(TTS, 'tts:ruby', 'text');
          if (draft) part.setAttributeNS(STUDIO, 'studio:id', unit.id);
          setTime(part, unit.beginMs, unit.endMs, draft);
          part.textContent = unit.reading;
          reading.appendChild(part);
        }
        span.appendChild(reading);
      }
      parent.appendChild(span);
    };
    if (isBackgroundLine(line)) {
      const span = xml.createElementNS(TTML, 'span');
      span.setAttributeNS(TTM, 'ttm:role', 'x-bg');
      const bgId = standaloneBgIds.get(line.id)!;
      span.setAttributeNS(XML, 'xml:id', bgId);
      setTime(span, line.beginMs, line.endMs, draft);
      line.words.forEach((word, index) => appendWord(span, word, `${index === 0 ? '(' : ''}${word.text}${index === line.words.length - 1 ? ')' : ''}`));
      p.appendChild(span);
    } else {
      for (const word of line.words) appendWord(p, word, word.text);

      for (const bg of backgrounds.get(line.id) ?? []) {
        const span = xml.createElementNS(TTML, 'span');
        span.setAttributeNS(TTM, 'ttm:role', 'x-bg');
        span.setAttributeNS(XML, 'xml:id', bg.id);
        if (draft) span.setAttributeNS(STUDIO, 'studio:id', bg.id);
        if (bg.agentRefs.length) span.setAttributeNS(TTM, 'ttm:agent', bg.agentRefs.join(' '));
        setTime(span, bg.beginMs, bg.endMs, draft);
        bg.words.forEach((word, index) => appendWord(span, word, `${index === 0 ? '(' : ''}${word.text}${index === bg.words.length - 1 ? ')' : ''}`));

        p.appendChild(span);
      }
    }
    div.appendChild(p);
  }
  return new XMLSerializer().serializeToString(xml).replace(/>([\s]+)</g, (_, whitespace: string) => `>${whitespace.replace(/\r/g, '&#13;').replace(/\n/g, '&#10;')}<`);
}
