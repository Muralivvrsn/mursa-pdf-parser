/**
 * Mursa PDF Parser - Metadata Extraction Module
 *
 * Extracts document metadata including:
 * - Document Information Dictionary (Title, Author, Subject, etc.)
 * - XMP Metadata
 * - Document structure information
 */

import { PDFString, PDFStream } from '../core/objects.js';
import { FilterHandler } from '../filters/index.js';

/**
 * MetadataExtractor - extracts metadata from PDF documents
 */
export class MetadataExtractor {
  constructor(parser) {
    this.parser = parser;
    this.filterHandler = new FilterHandler();
  }

  /**
   * Extract all metadata from the PDF
   */
  extract() {
    return {
      info: this.extractDocumentInfo(),
      xmp: this.extractXMP(),
      structure: this.extractStructure(),
    };
  }

  /**
   * Extract Document Information Dictionary
   * Standard keys: Title, Author, Subject, Keywords, Creator, Producer,
   *                CreationDate, ModDate, Trapped
   */
  extractDocumentInfo() {
    const info = this.parser.getInfo();
    if (!info) return null;

    const result = {};

    // Standard document info fields
    const fields = [
      'Title',
      'Author',
      'Subject',
      'Keywords',
      'Creator',
      'Producer',
      'CreationDate',
      'ModDate',
      'Trapped',
    ];

    for (const field of fields) {
      const value = info.get(field);
      if (value) {
        result[field] = this.parseValue(value);
      }
    }

    // Also include any custom fields
    for (const key of info.keys()) {
      if (!fields.includes(key) && !result[key]) {
        const value = info.get(key);
        if (value) {
          result[key] = this.parseValue(value);
        }
      }
    }

    return result;
  }

  /**
   * Parse a PDF value to JavaScript
   */
  parseValue(value) {
    if (value instanceof PDFString) {
      const str = value.toUnicode();

      // Parse PDF date format: D:YYYYMMDDHHmmSSOHH'mm'
      if (str.startsWith('D:')) {
        return this.parseDate(str);
      }

      return str;
    }

    if (value && typeof value === 'object') {
      if (value.value !== undefined) {
        return value.value;
      }
      if (value.name !== undefined) {
        return value.name;
      }
    }

    return value;
  }

  /**
   * Parse PDF date format
   */
  parseDate(dateStr) {
    // Format: D:YYYYMMDDHHmmSSOHH'mm'
    // O can be +, -, or Z
    const match = dateStr.match(
      /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Z+-])?(\d{2})?'?(\d{2})?'?/
    );

    if (!match) return dateStr;

    const [, year, month, day, hour, minute, second, tzSign, tzHour, tzMinute] = match;

    try {
      const date = new Date(
        parseInt(year),
        parseInt(month || '01') - 1,
        parseInt(day || '01'),
        parseInt(hour || '00'),
        parseInt(minute || '00'),
        parseInt(second || '00')
      );

      // Apply timezone offset
      if (tzSign && tzSign !== 'Z') {
        const offset = (parseInt(tzHour || '0') * 60 + parseInt(tzMinute || '0')) *
                       (tzSign === '-' ? -1 : 1);
        date.setMinutes(date.getMinutes() - offset - date.getTimezoneOffset());
      }

      return {
        raw: dateStr,
        date: date.toISOString(),
        formatted: date.toLocaleString(),
      };
    } catch {
      return dateStr;
    }
  }

  /**
   * Extract XMP metadata (if present)
   */
  extractXMP() {
    const catalog = this.parser.getCatalog();
    const metadataRef = catalog.get('Metadata');

    if (!metadataRef) return null;

    const metadataStream = this.parser.resolveReference(metadataRef);
    if (!(metadataStream instanceof PDFStream)) return null;

    // Decode the stream
    const filters = metadataStream.filter;
    let data = metadataStream.data;

    for (const filter of filters) {
      data = this.filterHandler.decode(filter, data, metadataStream.decodeParms);
    }

    const xmpText = new TextDecoder('utf-8').decode(data);

    return this.parseXMP(xmpText);
  }

  /**
   * Parse XMP metadata XML
   */
  parseXMP(xmpText) {
    const result = {
      raw: xmpText,
      parsed: {},
    };

    // Extract common XMP properties using regex (simple approach)
    const namespaces = {
      'dc:title': 'title',
      'dc:creator': 'creator',
      'dc:description': 'description',
      'dc:subject': 'subject',
      'dc:rights': 'rights',
      'dc:date': 'date',
      'dc:language': 'language',
      'xmp:CreateDate': 'createDate',
      'xmp:ModifyDate': 'modifyDate',
      'xmp:CreatorTool': 'creatorTool',
      'pdf:Producer': 'producer',
      'pdf:Keywords': 'keywords',
      'pdf:PDFVersion': 'pdfVersion',
      'pdfaid:part': 'pdfaPart',
      'pdfaid:conformance': 'pdfaConformance',
    };

    for (const [xmpTag, resultKey] of Object.entries(namespaces)) {
      const [ns, tag] = xmpTag.split(':');

      // Try different patterns
      const patterns = [
        // Simple tag: <dc:title>value</dc:title>
        new RegExp(`<${xmpTag}>([^<]+)</${xmpTag}>`, 'i'),
        // With rdf:li: <dc:title><rdf:Alt><rdf:li>value</rdf:li></rdf:Alt></dc:title>
        new RegExp(`<${xmpTag}>[\\s\\S]*?<rdf:li[^>]*>([^<]+)</rdf:li>`, 'i'),
        // With rdf:Bag: <dc:subject><rdf:Bag><rdf:li>value</rdf:li></rdf:Bag></dc:subject>
        new RegExp(`<${xmpTag}>[\\s\\S]*?<rdf:Bag>([\\s\\S]*?)</rdf:Bag>`, 'i'),
      ];

      for (const pattern of patterns) {
        const match = xmpText.match(pattern);
        if (match) {
          let value = match[1].trim();

          // If it's a Bag, extract all li items
          if (value.includes('<rdf:li')) {
            const items = [];
            const liRegex = /<rdf:li[^>]*>([^<]+)<\/rdf:li>/g;
            let liMatch;
            while ((liMatch = liRegex.exec(value)) !== null) {
              items.push(liMatch[1].trim());
            }
            value = items.length > 1 ? items : items[0] || value;
          }

          result.parsed[resultKey] = value;
          break;
        }
      }
    }

    return result;
  }

  /**
   * Extract document structure information
   */
  extractStructure() {
    const catalog = this.parser.getCatalog();

    return {
      version: this.parser.version,
      pageCount: this.parser.getPageCount(),
      pageLayout: catalog.get('PageLayout')?.name || 'SinglePage',
      pageMode: catalog.get('PageMode')?.name || 'UseNone',
      hasOutlines: catalog.has('Outlines'),
      hasAcroForm: catalog.has('AcroForm'),
      hasMarkInfo: catalog.has('MarkInfo'),
      hasStructTreeRoot: catalog.has('StructTreeRoot'),
      language: catalog.get('Lang')?.value,
      encryption: this.getEncryptionInfo(),
      permissions: this.getPermissions(),
    };
  }

  /**
   * Get encryption information
   */
  getEncryptionInfo() {
    const encryptRef = this.parser.trailer?.get('Encrypt');
    if (!encryptRef) return null;

    const encrypt = this.parser.resolveReference(encryptRef);
    if (!encrypt) return null;

    return {
      filter: encrypt.get('Filter')?.name,
      version: encrypt.get('V')?.value,
      revision: encrypt.get('R')?.value,
      length: encrypt.get('Length')?.value,
    };
  }

  /**
   * Get document permissions (if encrypted)
   */
  getPermissions() {
    const encryptRef = this.parser.trailer?.get('Encrypt');
    if (!encryptRef) return null;

    const encrypt = this.parser.resolveReference(encryptRef);
    if (!encrypt) return null;

    const P = encrypt.get('P')?.value;
    if (P === undefined) return null;

    // Decode permission flags (Table 22 in PDF spec)
    return {
      print: Boolean(P & 4),
      modify: Boolean(P & 8),
      copy: Boolean(P & 16),
      annotate: Boolean(P & 32),
      fillForms: Boolean(P & 256),
      extractForAccessibility: Boolean(P & 512),
      assemble: Boolean(P & 1024),
      printHighQuality: Boolean(P & 2048),
    };
  }

  /**
   * Get document outlines (bookmarks)
   */
  extractOutlines() {
    const catalog = this.parser.getCatalog();
    const outlinesRef = catalog.get('Outlines');

    if (!outlinesRef) return null;

    const outlines = this.parser.resolveReference(outlinesRef);
    if (!outlines) return null;

    const firstRef = outlines.get('First');
    if (!firstRef) return [];

    return this.buildOutlineTree(firstRef);
  }

  /**
   * Recursively build outline tree
   */
  buildOutlineTree(itemRef) {
    const items = [];
    let currentRef = itemRef;

    while (currentRef) {
      const item = this.parser.resolveReference(currentRef);
      if (!item) break;

      const title = item.get('Title');
      const outline = {
        title: title instanceof PDFString ? title.toUnicode() : String(title?.value || ''),
        children: [],
      };

      // Get destination
      const dest = item.get('Dest');
      if (dest) {
        outline.destination = this.parseDestination(dest);
      }

      // Get action
      const action = item.get('A');
      if (action) {
        outline.action = this.parseAction(this.parser.resolveReference(action));
      }

      // Recurse into children
      const firstChild = item.get('First');
      if (firstChild) {
        outline.children = this.buildOutlineTree(firstChild);
      }

      items.push(outline);

      // Move to next sibling
      currentRef = item.get('Next');
    }

    return items;
  }

  /**
   * Parse a destination
   */
  parseDestination(dest) {
    const resolved = this.parser.resolveReference(dest);

    if (resolved?.items) {
      // Array destination: [page /type params...]
      return {
        type: 'explicit',
        page: resolved.items[0]?.objectNumber,
        fit: resolved.items[1]?.name,
      };
    }

    if (resolved?.name) {
      return { type: 'named', name: resolved.name };
    }

    return null;
  }

  /**
   * Parse an action
   */
  parseAction(action) {
    if (!action) return null;

    const type = action.get('S')?.name;
    const result = { type };

    switch (type) {
      case 'GoTo':
        result.destination = this.parseDestination(action.get('D'));
        break;
      case 'URI':
        const uri = action.get('URI');
        result.uri = uri instanceof PDFString ? uri.value : String(uri);
        break;
      case 'GoToR':
        result.file = action.get('F')?.value;
        result.destination = this.parseDestination(action.get('D'));
        break;
    }

    return result;
  }
}

export default MetadataExtractor;
